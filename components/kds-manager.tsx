"use client";

import { useEffect, useRef, useState } from "react";
import { BellOff, Check, CheckCheck, ChefHat, Clock3, Flame, LayoutList, Volume2, VolumeX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { demoOrders, type DisplayOrder } from "@/lib/demo-orders";
import { KdsBleClient, type BleMessage } from "@/lib/kds-ble";

type View = "orders" | "summary" | "ready";

function formatTime(seconds: number) {
  return Math.floor(seconds / 60).toString().padStart(2, "0") + ":" + (seconds % 60).toString().padStart(2, "0");
}

function orderEntries(order: DisplayOrder) {
  return [...order.items.map((item) => item.id), ...(order.note ? [order.id + "-note"] : [])];
}

export default function KdsManager() {
  const [orders, setOrders] = useState<DisplayOrder[]>([]);
  const [preview, setPreview] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [synchronized, setSynchronized] = useState(false);
  const client = useRef<KdsBleClient | null>(null);
  const incoming = useRef<(packet: BleMessage) => void>(() => {});
  const physicalKey = useRef<(key: string) => void>(() => {});
  const synchronizedRef = useRef(false);
  const actionPending = useRef(false);
  const snapshot = useRef<{ id: string; total: number; chunks: Map<number, string>; bytes: number } | null>(null);
  const completedSnapshots = useRef(new Set<string>());
  const sequencedSync = useRef(false);
  const revisions = useRef(new Map<string, number>());
  const awaitingUpdate = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [view, setView] = useState<View>("orders");
  const [selectedId, setSelectedId] = useState("024");
  const [selectedItemId, setSelectedItemId] = useState("24-1");
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [navigationMode, setNavigationMode] = useState<"orders" | "items">("orders");
  const [summaryIndex, setSummaryIndex] = useState(0);
  const [capacity, setCapacity] = useState({ columns: 3, rows: 2, summaryRows: 3 });
  const grid = useRef<HTMLDivElement>(null);
  const activeOrders = orders.filter((order) => order.status !== "ready");
  const readyOrders = orders.filter((order) => order.status === "ready");
  const availableOrders = view === "ready" ? readyOrders : activeOrders;
  const selected = availableOrders.find((order) => order.id === selectedId) ?? availableOrders[0];
  const selectedIndex = Math.max(0, availableOrders.findIndex((order) => order.id === selected?.id));
  const page = Math.floor(selectedIndex / capacity.columns);
  const visibleOrders = availableOrders.slice(page * capacity.columns, (page + 1) * capacity.columns);
  const selectedItem = selected?.items.find((item) => item.id === selectedItemId);
  const preparingCount = activeOrders.filter((order) => order.status === "preparing").length;
  const totals = new Map<string, number>();
  activeOrders.forEach((order) => order.items.forEach((item) => {
    if (!item.done) totals.set(item.name, (totals.get(item.name) ?? 0) + item.quantity);
  }));
  const summaryItems = [...totals];
  const summaryCapacity = capacity.columns * capacity.summaryRows;
  const summaryPage = Math.floor(Math.min(summaryIndex, Math.max(0, summaryItems.length - 1)) / summaryCapacity);
  const totalItems = [...totals.values()].reduce((sum, quantity) => sum + quantity, 0);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("preview") === "1") {
      setPreview(true);
      setOrders(structuredClone(demoOrders));
      return;
    }
    const connection = new KdsBleClient("KDS", (packet) => incoming.current(packet), (ready, info) => {
      setConnected(ready); setMessage(info);
      if (!ready) {
        synchronizedRef.current = false; setSynchronized(false); setVolume(null);
        snapshot.current = null; completedSnapshots.current.clear(); sequencedSync.current = false;
        for (const timer of awaitingUpdate.current.values()) clearTimeout(timer);
        awaitingUpdate.current.clear();
      }
    });
    client.current = connection;
    return () => {
      for (const timer of awaitingUpdate.current.values()) clearTimeout(timer);
      awaitingUpdate.current.clear();
      connection.disconnect(); client.current = null;
    };
  }, []);

  useEffect(() => {
    if (!connected) return;
    const sync = () => {
      if (!synchronizedRef.current) void client.current?.send("SYNC_REQUEST", "SERVER", {}).catch((error: Error) => setMessage(error.message));
    };
    sync();
    const timer = window.setInterval(sync, 4000);
    return () => window.clearInterval(timer);
  }, [connected]);

  useEffect(() => {
    incoming.current = (packet) => {
      if (packet.type === "VOLUME_EVENT" && packet.src === "BRIDGE" && packet.dst === "KDS") {
        const level = packet.data.level;
        if (typeof level === "number" && Number.isInteger(level) && level >= 0 && level <= 100 && typeof packet.data.muted === "boolean") {
          setVolume(level);
          setMuted(packet.data.muted);
        }
        return;
      }
      if (packet.type === "KEY_EVENT" && packet.src === "BRIDGE" && packet.data.event === "PRESS" && typeof packet.data.key === "string") { physicalKey.current(packet.data.key.toLowerCase()); return; }
      if (packet.type === "ERROR") { setMessage("BLE: " + String(packet.data.code)); return; }
      if (packet.src !== "SERVER") return;
      const valid = (value: unknown): value is DisplayOrder => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return false;
        const row = value as DisplayOrder;
        return typeof row.id === "string" && row.id.length > 0 && typeof row.source === "string" && ["pending", "preparing", "ready"].includes(row.status) && typeof row.priority === "boolean" && Number.isFinite(row.elapsedSeconds) && row.elapsedSeconds >= 0 && (row.note === undefined || typeof row.note === "string") && Array.isArray(row.items) && row.items.every((item) => item && typeof item === "object" && typeof item.id === "string" && item.id.length > 0 && typeof item.name === "string" && Number.isInteger(item.quantity) && item.quantity > 0 && typeof item.done === "boolean" && (item.note === undefined || typeof item.note === "string")) && new Set(row.items.map((item) => item.id)).size === row.items.length;
      };
      if (packet.type === "SYNC_RESPONSE") {
        const acknowledge = (code?: string) => void client.current?.send(code ? "ERROR" : "ACK", "SERVER", { ref: packet.id, ...(code ? { code } : { status: "OK" }) }).catch((error: Error) => setMessage(error.message));
        const commit = (rows: DisplayOrder[]) => {
          setOrders((current) => rows.map((row) => ({ ...row, elapsedSeconds: Math.max(row.elapsedSeconds, current.find((existing) => existing.id === row.id)?.elapsedSeconds ?? 0) })));
          const visible = rows.filter((row) => view === "ready" ? row.status === "ready" : row.status !== "ready");
          const selected = visible.find((row) => row.id === selectedId) ?? visible[0];
          if (selected) selectOrder(selected);
          else { setSelectedId(""); setSelectedItemId(""); }
          snapshot.current = null;
          for (const timer of awaitingUpdate.current.values()) clearTimeout(timer);
          awaitingUpdate.current.clear();
          synchronizedRef.current = true; setSynchronized(true); setMessage("Órdenes recibidas de Comal por BLE.");
        };
        // Compatibilidad con una foto atómica antigua; una serie sin metadatos no acredita integridad.
        if (packet.data.sync_id === undefined) {
          if (sequencedSync.current) { acknowledge("INVALID_MSG"); return; }
          if (packet.data.reset === true && packet.data.done === true && Array.isArray(packet.data.orders) && packet.data.orders.every(valid)) { commit(packet.data.orders); acknowledge(); }
          else { synchronizedRef.current = false; setSynchronized(false); acknowledge("INVALID_MSG"); }
          return;
        }
        const { sync_id: id, index, total, chunk } = packet.data;
        if (typeof id !== "string" || !id || id.length > 64 || !Number.isInteger(index) || !Number.isInteger(total) || (total as number) < 1 || (total as number) > 4096 || (index as number) < 0 || (index as number) >= (total as number) || typeof chunk !== "string" || new TextEncoder().encode(chunk).length > 384) { acknowledge("INVALID_MSG"); return; }
        if (completedSnapshots.current.has(id)) { acknowledge(); return; }
        if (snapshot.current?.id !== id) {
          if (index !== 0) { acknowledge("INVALID_MSG"); return; }
          snapshot.current = { id, total: total as number, chunks: new Map(), bytes: 0 };
          sequencedSync.current = true;
          synchronizedRef.current = false; setSynchronized(false);
        }
        const active = snapshot.current;
        if (active.total !== total || (active.chunks.has(index as number) && active.chunks.get(index as number) !== chunk)) { acknowledge("INVALID_MSG"); return; }
        if (!active.chunks.has(index as number)) {
          const bytes = new TextEncoder().encode(chunk).length;
          if (active.bytes + bytes > 1048576) { snapshot.current = null; acknowledge("INVALID_MSG"); return; }
          active.chunks.set(index as number, chunk); active.bytes += bytes;
        }
        if (active.chunks.size === active.total) {
          try {
            const rows: unknown = JSON.parse(Array.from({ length: active.total }, (_, part) => active.chunks.get(part)).join(""));
            if (!Array.isArray(rows) || !rows.every(valid) || new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error("Foto de órdenes inválida.");
            commit(rows);
            completedSnapshots.current.add(id);
            snapshot.current = null;
          } catch { snapshot.current = null; acknowledge("INVALID_MSG"); return; }
        }
        acknowledge();
      } else if (packet.type === "ORDER_UPDATE" && valid(packet.data.order)) {
        const updated = packet.data.order;
        revisions.current.set(updated.id, (revisions.current.get(updated.id) ?? 0) + 1);
        clearTimeout(awaitingUpdate.current.get(updated.id)); awaitingUpdate.current.delete(updated.id);
        setOrders((current) => current.some((row) => row.id === updated.id) ? current.map((row) => row.id === updated.id ? { ...updated, elapsedSeconds: Math.max(row.elapsedSeconds, updated.elapsedSeconds) } : row) : [...current, updated]);
        if (updated.id === selectedId) {
          if (updated.status === "ready" && view === "orders") {
            const next = orders.find((row) => row.id !== updated.id && row.status !== "ready");
            if (next) selectOrder(next);
            else { setSelectedId(""); setSelectedItemId(""); }
          } else if (updated.items.find((item) => item.id === selectedItemId)?.done) {
            const next = updated.items.find((item) => !item.done);
            if (next) setSelectedItemId(next.id);
          }
        }
      }
    };
  });

  async function connect() {
    setConnecting(true);
    try { await client.current?.connect(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo conectar."); }
    finally { setConnecting(false); }
  }

  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const resize = () => {
      const style = getComputedStyle(element);
      const rowHeight = parseFloat(style.getPropertyValue("--item-height"));
      const cardChrome = parseFloat(style.getPropertyValue("--card-chrome"));
      const columns = Math.max(1, Math.min(3, Math.floor((element.clientWidth + 8) / 228)));
      const rows = Math.max(1, Math.floor((element.clientHeight - cardChrome) / rowHeight));
      const gap = parseFloat(style.rowGap) || 8;
      const summaryRows = Math.max(1, Math.floor((element.clientHeight - 2 + gap) / (rowHeight + gap)));
      setCapacity((current) => current.columns === columns && current.rows === rows && current.summaryRows === summaryRows ? current : { columns, rows, summaryRows });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => observer.disconnect();
  }, [connected, preview]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setOrders((current) => current.map((order) => order.status === "ready" ? order : { ...order, elapsedSeconds: order.elapsedSeconds + 1 }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);

  function selectOrder(order: DisplayOrder) {
    setSelectedId(order.id);
    setSelectedItemId(order.items.find((item) => !item.done)?.id ?? orderEntries(order)[0] ?? "");
  }

  useEffect(() => {
    if (volume === null) return;
    const timer = window.setTimeout(() => setVolume(null), 2000);
    return () => window.clearTimeout(timer);
  }, [volume]);

  function changeView(next: View) {
    setView(next);
    setNavigationMode("orders");
    setSummaryIndex(0);
    const first = (next === "ready" ? readyOrders : activeOrders)[0];
    if (first) selectOrder(first);
  }

  async function updateSelected(action: string, notice: string) {
    if (!selected || !connected || !synchronizedRef.current || actionPending.current || !client.current) return;
    actionPending.current = true;
    const revision = revisions.current.get(selected.id) ?? 0;
    try {
      await client.current.request("ORDER_ACTION", "SERVER", { order_id: selected.id, action, ...(action === "ITEM_DONE" ? { item_id: selectedItemId } : {}) });
      setMessage("Orden #" + selected.id + ": " + notice);
      if ((revisions.current.get(selected.id) ?? 0) === revision) {
        clearTimeout(awaitingUpdate.current.get(selected.id));
        const timer = setTimeout(() => {
          awaitingUpdate.current.delete(selected.id); synchronizedRef.current = false; setSynchronized(false);
          void client.current?.send("SYNC_REQUEST", "SERVER", {}).catch((error: Error) => setMessage(error.message));
        }, 2000);
        awaitingUpdate.current.set(selected.id, timer);
      }
      if (action === "RECALL") setView("orders");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se confirmó la acción.");
      synchronizedRef.current = false; setSynchronized(false);
      void client.current?.send("SYNC_REQUEST", "SERVER", {}).catch(() => {});
    }
    finally { actionPending.current = false; }
  }

  function startOrder() {
    if (view !== "orders" || selected?.status !== "pending") { setMessage("Selecciona una orden pendiente para iniciar."); return; }
    void updateSelected("START", "en preparación");
  }

  function completeItem() {
    if (view !== "orders" || selected?.status !== "preparing") { setMessage("Inicia la preparación antes de completar productos."); return; }
    if (!selectedItem || selectedItem.done) { setMessage("No hay un producto pendiente seleccionado."); return; }
    void updateSelected("ITEM_DONE", selectedItem.name + " completado");
  }

  function prioritizeOrder() {
    if (view !== "orders" || !selected) { setMessage("Selecciona una orden activa para priorizar."); return; }
    if (selected.priority) { setMessage("La orden ya tiene prioridad."); return; }
    void updateSelected("RUSH", "prioridad asignada");
  }

  function completeOrder() {
    if (view !== "orders" || selected?.status !== "preparing") { setMessage("Inicia la preparación antes de completar la orden."); return; }
    void updateSelected("BUMP", "lista para entregar");
    setNavigationMode("orders");
  }

  function recallOrder() {
    if (view !== "ready" || !selected) { setMessage("No hay una orden lista para recuperar."); return; }
    void updateSelected("RECALL", "recuperada en preparación");
    setNavigationMode("orders");
  }

  function navigate(direction: number) {
    if (view === "summary") {
      setSummaryIndex((current) => Math.max(0, Math.min(summaryItems.length - 1, current + direction)));
    } else if (selected && navigationMode === "items") {
      const entries = orderEntries(selected);
      const index = Math.max(0, entries.indexOf(selectedItemId));
      setSelectedItemId(entries[Math.max(0, Math.min(entries.length - 1, index + direction))] ?? "");
    } else {
      const next = availableOrders[Math.max(0, Math.min(availableOrders.length - 1, selectedIndex + direction))];
      if (next) selectOrder(next);
    }
  }

  // Hardware events and optional desktop keyboard shortcuts share the same selection.
  useEffect(() => {
    function handleInput(key: string) {
      if (key === "#") { setMuted(true); setMessage("Alerta sonora silenciada"); return; }
      if (!preview && (!connected || !synchronizedRef.current)) { setMessage("Esperando sincronización con Comal."); return; }
      if (key === "arrowright" || key === "arrowdown") navigate(1);
      else if (key === "arrowleft" || key === "arrowup") navigate(-1);
      else if (key === "enter" && view !== "summary") setNavigationMode((current) => current === "orders" ? "items" : "orders");
      else if (key === "escape") changeView("orders");
      else if (/^[1-9]$/.test(key)) {
        if (view === "summary") { setMessage("Vuelve a las órdenes con 0 para seleccionar una."); return; }
        const order = availableOrders[Number(key) - 1];
        if (order) { selectOrder(order); setMessage("Orden #" + order.id + " seleccionada."); }
        else setMessage("No hay una orden en la posición " + key + ".");
      } else if (key === "a") startOrder();
      else if (key === "b") completeItem();
      else if (key === "c") prioritizeOrder();
      else if (key === "d") completeOrder();
      else if (key === "0") { changeView(view === "summary" ? "orders" : "summary"); setMessage(view === "summary" ? "Órdenes activas" : "Resumen de productos"); }
      else if (key === "*") { if (view === "ready") recallOrder(); else { changeView("ready"); setMessage(readyOrders.length ? "Selecciona una orden y pulsa * para recuperarla." : "No hay órdenes listas para recuperar."); } }
    }
    physicalKey.current = handleInput;
    function handleKey(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      const key = event.key.toLowerCase();
      if (!preview && !connected && key === "enter") { event.preventDefault(); if (!connecting) void connect(); return; }
      const handled = ["arrowright", "arrowdown", "arrowleft", "arrowup", "enter", "escape", "a", "b", "c", "d", "0", "*", "#"].includes(key) || /^[1-9]$/.test(key);
      if (handled) { event.preventDefault(); handleInput(key); }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  if (!connected && !preview) return <div className="kds-shell"><header className="topbar"><div className="brand"><span className="brand-mark" aria-hidden="true" />Comal <span className="text-orange-500">Core</span></div></header><main className="connection-screen"><button onClick={() => void connect()} disabled={connecting}>{connecting ? "Vinculando…" : "Vincular"}</button></main></div>;

  return (
    <div className="kds-shell">
      {volume !== null && <aside className="volume-dialog" role="status" aria-live="polite" aria-atomic="true">
        <span>Volumen</span>
        <div className="volume-track" role="meter" aria-label="Volumen del buzzer" aria-valuemin={0} aria-valuemax={100} aria-valuenow={volume}>
          <div style={{ height: volume + "%" }} />
        </div>
        {muted || volume === 0 ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
        <strong>{volume}%</strong>
      </aside>}
      <header className="topbar">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /><span>Comal <span className="text-orange-500">Core</span></span><span className="kitchen-label"><ChefHat size={16} aria-hidden="true" />Cocina</span></div>
        <div className="metrics" aria-label="Resumen de órdenes"><span>Pendientes <strong>{activeOrders.length - preparingCount}</strong></span><span>Preparando <strong>{preparingCount}</strong></span><span>Listas <strong>{readyOrders.length}</strong></span></div>
      </header>
      <main className="workspace">
        <div className="section-heading"><h1>{view === "summary" ? "Resumen de productos" : view === "ready" ? "Órdenes listas" : "Órdenes de cocina"}<span>{view === "summary" ? totalItems + " por preparar" : availableOrders.length}</span></h1><span className="demo-label">{preview ? "Vista previa · Datos de ejemplo" : <>BLE conectado · {synchronized ? "Comal sincronizado" : "Esperando Comal"}</>}</span></div>
        <div className={cn("display-grid", view === "summary" && "summary-grid")} ref={grid} style={{ gridTemplateColumns: "repeat(" + capacity.columns + ", minmax(0, 1fr))" }}>
          {view === "summary" ? (
            summaryItems.length ? summaryItems.slice(summaryPage * summaryCapacity, (summaryPage + 1) * summaryCapacity).map(([name, quantity], index) => <div key={name} className={cn("summary-row", summaryPage * summaryCapacity + index === Math.min(summaryIndex, summaryItems.length - 1) && "item-selected")}><LayoutList size={18} aria-hidden="true" /><span>{name}</span><strong>{quantity}</strong></div>) : <section className="empty-state"><CheckCheck aria-hidden="true" /><h2>Todo preparado</h2><p>No hay productos pendientes.</p></section>
          ) : visibleOrders.length === 0 ? (
            <section className="empty-state"><CheckCheck aria-hidden="true" /><h2>{!synchronized ? "Esperando órdenes de Comal" : view === "ready" ? "No hay órdenes listas" : "Todo al día"}</h2><p>{!synchronized ? "Mantén abierta la pestaña SERVER de Comal y conecta ambos equipos al ESP32." : view === "ready" ? "Las órdenes completadas aparecerán aquí." : "No hay órdenes pendientes de preparación."}</p></section>
          ) : visibleOrders.map((order, index) => {
            const isSelected = selected?.id === order.id;
            const entries = orderEntries(order);
            const itemIndex = isSelected ? Math.max(0, entries.indexOf(selectedItemId)) : 0;
            const itemPage = Math.floor(itemIndex / capacity.rows);
            const finished = order.items.filter((item) => item.done).length;
            return <article key={order.id} className={cn("order-card", isSelected && "selected")} aria-label={"Orden " + order.id + (isSelected ? ", seleccionada" : "")}>
              <div className="order-header"><div className="order-identity"><span className={cn("order-number", isSelected && "active")}>{page * capacity.columns + index + 1}</span><div><strong>#{order.id}</strong><span className="order-source">{order.source}</span></div></div><span className="elapsed"><Clock3 size={13} aria-hidden="true" />{formatTime(order.elapsedSeconds)}</span></div>
              <div className="order-status"><Badge variant="secondary" className={cn(order.status === "preparing" ? "bg-orange-50 text-orange-800" : order.status === "ready" ? "bg-green-50 text-green-800" : "bg-slate-100 text-slate-600")}>
                {order.status === "preparing" ? <Flame aria-hidden="true" /> : order.status === "ready" ? <CheckCheck aria-hidden="true" /> : <Clock3 aria-hidden="true" />}{order.status === "preparing" ? "En preparación" : order.status === "ready" ? "Lista" : "Pendiente"}
              </Badge>{order.priority && <Badge variant="outline" className="border-purple-200 bg-purple-50 text-purple-800">Prioritaria</Badge>}</div>
              <div className="order-items">{entries.slice(itemPage * capacity.rows, (itemPage + 1) * capacity.rows).map((id) => {
                const item = order.items.find((entry) => entry.id === id);
                const highlighted = isSelected && id === selectedItemId;
                return item ? <div key={id} className={cn("order-item", item.done && "item-done", highlighted && "item-selected")}>
                  <span className="item-quantity">{item.quantity}</span><div className="item-detail"><span>{item.name}</span>{item.note && <small>{item.note}</small>}</div><span className={cn("item-check", item.done && "checked")} aria-label={item.done ? "Completado" : "Pendiente"}>{item.done && <Check size={14} />}</span>
                </div> : <div key={id} className={cn("order-note", highlighted && "item-selected")}><span>Nota de la orden</span><p>{order.note}</p></div>;
              })}</div>
              <div className="order-footer"><span>{finished}/{order.items.length} completados</span><span>Detalle {itemPage + 1}/{Math.max(1, Math.ceil(entries.length / capacity.rows))}</span></div>
            </article>;
          })}
        </div>
      </main>
      <footer className="statusbar">
        <span role="status" aria-live="polite" className="status-message">{message || (view === "summary" ? "Cantidades pendientes de todas las órdenes" : selected ? "Orden #" + selected.id + " · Navegación: " + (navigationMode === "orders" ? "órdenes" : "productos y notas") : "Sin orden seleccionada")}</span>
        {muted && <BellOff size={14} aria-label="Alerta silenciada" />}
        <span className="page-indicator">Página {view === "summary" ? summaryPage + 1 : page + 1}/{Math.max(1, Math.ceil((view === "summary" ? summaryItems.length : availableOrders.length) / (view === "summary" ? summaryCapacity : capacity.columns)))}</span>
      </footer>
    </div>
  );
}
