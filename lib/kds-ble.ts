"use client";

type Role = "SERVER" | "KDS" | "BRIDGE";
export type BleMessage = { v: number; id: string; type: string; src: Role; dst: Role; data: Record<string, unknown> };
interface Characteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<Characteristic>;
  writeValueWithResponse(value: Uint8Array): Promise<void>;
}
interface Device extends EventTarget {
  gatt?: { connected: boolean; connect(): Promise<{ getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<Characteristic> }> }>; disconnect(): void };
}
interface Bluetooth { requestDevice(options: { filters: { services: string[] }[] }): Promise<Device> }
const SERVICE = "9f720000-7c40-4a25-9e10-6d33b7520000";
const RX = "9f720001-7c40-4a25-9e10-6d33b7520000";
const TX = "9f720002-7c40-4a25-9e10-6d33b7520000";

export class KdsBleClient {
  private device?: Device;
  private rx?: Characteristic;
  private tx?: Characteristic;
  private generation = 0;
  private transport = 0;
  private writes: Promise<void> = Promise.resolve();
  private frame?: { id: number; count: number; next: number; bytes: number[]; started: number };
  private pending = new Map<string, { source: Role; finish: (message?: BleMessage, error?: Error) => void }>();

  constructor(private role: "SERVER" | "KDS", private receive: (message: BleMessage) => void | Promise<void>, private status: (connected: boolean, message: string) => void) {}

  async connect() {
    this.disconnect();
    const bluetooth = (navigator as Navigator & { bluetooth?: Bluetooth }).bluetooth;
    if (!bluetooth || !window.isSecureContext) throw new Error("Usa Chrome/Edge con Bluetooth en HTTPS o localhost.");
    const generation = this.generation;
    let device: Device | undefined, tx: Characteristic | undefined;
    let connected = false;
    const checkGeneration = () => {
      if (generation !== this.generation) throw new Error("La conexión BLE cambió durante la conexión.");
    };
    try {
      // Must run directly from the operator's initial click/key gesture.
      device = await bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
      checkGeneration();
      this.device = device;
      device.addEventListener("gattserverdisconnected", this.lost);
      const server = await device.gatt?.connect();
      connected = !!server;
      checkGeneration();
      if (!server) throw new Error("No se pudo conectar con el ESP32.");
      const service = await server.getPrimaryService(SERVICE);
      checkGeneration();
      const rx = await service.getCharacteristic(RX);
      checkGeneration();
      this.rx = rx;
      tx = await service.getCharacteristic(TX);
      checkGeneration();
      this.tx = tx;
      tx.addEventListener("characteristicvaluechanged", this.notification);
      await tx.startNotifications();
      checkGeneration();
      await this.request("HELLO", "BRIDGE", {});
      checkGeneration();
      this.status(true, "ESP32 conectado · " + this.role);
    } catch (error) {
      if (generation === this.generation) this.disconnect();
      else {
        if (tx && tx !== this.tx) tx.removeEventListener("characteristicvaluechanged", this.notification);
        if (device && device !== this.device) {
          device.removeEventListener("gattserverdisconnected", this.lost);
          if (connected) device.gatt?.disconnect();
        }
      }
      throw error;
    }
  }

  disconnect() {
    this.generation++;
    this.tx?.removeEventListener("characteristicvaluechanged", this.notification);
    this.device?.removeEventListener("gattserverdisconnected", this.lost);
    this.device?.gatt?.disconnect();
    this.device = undefined; this.rx = undefined; this.tx = undefined; this.frame = undefined;
    this.writes = Promise.resolve();
    for (const pending of [...this.pending.values()]) pending.finish(undefined, new Error("Conexión BLE cerrada."));
  }

  private lost = () => { this.disconnect(); this.status(false, "Se perdió la conexión con el ESP32."); };

  async send(type: string, dst: Role, data: Record<string, unknown>, id = crypto.randomUUID()) {
    return this.sendWithGuard(type, dst, data, id);
  }

  private async sendWithGuard(type: string, dst: Role, data: Record<string, unknown>, id: string, active?: () => boolean) {
    const message: BleMessage = { v: 1, id, type, src: this.role, dst, data };
    const bytes = new TextEncoder().encode(JSON.stringify(message));
    if (bytes.length > 1024) throw new Error("El mensaje supera los 1024 bytes del prototipo.");
    const rx = this.rx, generation = this.generation;
    if (!rx) throw new Error("Conecta el ESP32 primero.");
    this.writes = this.writes.catch(() => {}).then(async () => {
      if (active && !active()) return;
      const transport = ++this.transport & 65535;
      const count = Math.ceil(bytes.length / 16);
      // Web Bluetooth does not expose the negotiated MTU: 20-byte writes also work at MTU 23.
      for (let index = 0; index < count; index++) {
        if (generation !== this.generation) throw new Error("La conexión cambió durante el envío.");
        const chunk = bytes.subarray(index * 16, (index + 1) * 16);
        const packet = new Uint8Array(4 + chunk.length);
        packet.set([transport & 255, transport >> 8, index, count]); packet.set(chunk, 4);
        await rx.writeValueWithResponse(packet);
      }
    });
    await this.writes;
    return id;
  }

  request(type: string, dst: Role, data: Record<string, unknown>): Promise<BleMessage> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>, retries = 0, finished = false;
      const finish = (message?: BleMessage, error?: Error) => {
        if (finished) return;
        finished = true; clearTimeout(timer); this.pending.delete(id);
        if (error) reject(error); else resolve(message!);
      };
      this.pending.set(id, { source: dst, finish });
      const attempt = () => {
        timer = setTimeout(() => finish(undefined, new Error("Tiempo de espera agotado durante el envío BLE.")), 30000);
        void this.sendWithGuard(type, dst, data, id, () => !finished).then(() => {
          if (finished) return;
          clearTimeout(timer);
          timer = setTimeout(() => { if (retries++ < 2) attempt(); else finish(undefined, new Error("Sin confirmación después de dos reintentos.")); }, 10000);
        }).catch((error: Error) => finish(undefined, error));
      };
      attempt();
    });
  }

  private notification = () => {
    const value = this.tx?.value;
    if (!value || value.byteLength < 5) return;
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const id = bytes[0] | bytes[1] << 8, index = bytes[2], count = bytes[3];
    if (!count || index >= count) { this.frame = undefined; return; }
    if (index === 0) this.frame = { id, count, next: 0, bytes: [], started: 0 };
    const frame = this.frame;
    if (!frame || frame.id !== id || frame.count !== count || frame.next !== index || (index !== 0 && Date.now() - frame.started > 5000) || frame.bytes.length + bytes.length - 4 > 1024) { this.frame = undefined; return; }
    frame.bytes.push(...bytes.subarray(4)); frame.next++; frame.started = Date.now();
    if (frame.next !== frame.count) return;
    this.frame = undefined;
    try {
      const source = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(frame.bytes));
      const message = JSON.parse(source) as BleMessage;
      // JSON.parse conserva la última clave; el puente debe interpretar el mismo objeto.
      const objects: (Set<string> | null)[] = [];
      for (let index = 0; index < source.length; index++) {
        const character = source[index];
        if (character === "{") objects.push(new Set());
        else if (character === "[") objects.push(null);
        else if (character === "}" || character === "]") objects.pop();
        else if (character === '"') {
          const start = index;
          for (index++; index < source.length && source[index] !== '"'; index++) if (source[index] === "\\") index++;
          let next = index + 1;
          while (/\s/.test(source[next] ?? "") && next < source.length) next++;
          if (source[next] === ":") {
            const keys = objects.at(-1);
            const key = JSON.parse(source.slice(start, index + 1)) as string;
            if (keys?.has(key)) return;
            keys?.add(key);
          }
        }
      }
      if (!message || typeof message !== "object" || Array.isArray(message) || message.v !== 1 || typeof message.id !== "string" || !message.id || message.id.length > 64 || typeof message.type !== "string" || !message.type || !message.data || typeof message.data !== "object" || Array.isArray(message.data) || message.dst !== this.role || !["BRIDGE", "SERVER", "KDS"].includes(message.src)) return;
      if (message.type === "PING") { void this.send("PONG", message.src, { ref: message.id }).catch(() => {}); return; }
      if (message.type === "ACK" || message.type === "ERROR") {
        const pending = this.pending.get(String(message.data.ref));
        if (pending && (pending.source === message.src || (message.type === "ERROR" && message.src === "BRIDGE"))) {
          pending.finish(message, message.type === "ERROR" ? new Error(String(message.data.code)) : message.data.status !== "OK" ? new Error("Confirmación inválida.") : undefined);
          return;
        }
      }
      const generation = this.generation;
      Promise.resolve(this.receive(message)).catch((error: Error) => { if (generation === this.generation && this.rx) this.status(true, error.message); });
    } catch { this.status(true, "Se descartó un mensaje BLE inválido."); }
  };
}
