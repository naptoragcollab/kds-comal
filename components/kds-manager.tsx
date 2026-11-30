"use client";

import { useEffect, useRef, useState } from "react";
import { BellOff, Check, CheckCheck, ChefHat, Clock3, Flame, LayoutList, Volume2, VolumeX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { demoOrders, type DisplayOrder } from "@/lib/demo-orders";
import { KdsBleClient, type BleMessage } from "@/lib/kds-ble";

type View = "orders" | "summary" | "ready";
type Action = "START" | "ITEM_DONE" | "RUSH" | "BUMP" | "RECALL";
type PendingAction = { orderId: string; action: Action; itemId?: string; expected: DisplayOrder; ack: boolean; sent: boolean; timer?: ReturnType<typeof setTimeout> };

function applyAction(order: DisplayOrder, action: Action, itemId?: string): DisplayOrder {
  if (action === "START") return { ...order, status: "preparing" };
  if (action === "RECALL") return { ...order, status: "preparing", items: order.items.map((item) => ({ ...item, done: false })) };
  if (action === "BUMP") return { ...order, status: "ready", items: order.items.map((item) => ({ ...item, done: true })) };
  if (action === "RUSH") return { ...order, priority: true };
  return { ...order, items: order.items.map((item) => item.id === itemId ? { ...item, done: true } : item) };
}

function projectOrders(orders: DisplayOrder[], actions: PendingAction[]) {
  return orders.map((order) => actions.filter((entry) => entry.orderId === order.id).reduce((row, entry) => applyAction(row, entry.action, entry.itemId), order));
}

function sameKitchenState(a: DisplayOrder, b: DisplayOrder) {
  return a.id === b.id && a.status === b.status && a.priority === b.priority && a.items.length === b.items.length && a.items.every((item, i) => item.id === b.items[i].id && item.done === b.items[i].done);
}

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
  const [pendingActions, setPendingActions] = useState<PendingAction[]>([]);
  const pendingCount = pendingActions.length;
  const pending = useRef<PendingAction[]>([]);
  const ordersRef = useRef(orders);
  const projectedRef = useRef(orders);
  const selectionRef = useRef({ view, selectedId, selectedItemId, navigationMode });
  const recovery = useRef(false);
  const generation = useRef(0);
  const hasSnapshot = useRef(false);
  const snapshotAckPending = useRef(false);
  const pump = useRef<() => void>(() => {});
  const onFailure = useRef<(sync: boolean) => void>(() => {});
  const project = (base: DisplayOrder[]) => projectOrders(base, pending.current);
  const publishPending = () => setPendingActions(pending.current.map((entry) => ({ ...entry })));
  const projectedOrders = projectOrders(orders, pendingActions);
  const activeOrders = projectedOrders.filter((order) => order.status !== "ready");
  const readyOrders = projectedOrders.filter((order) => order.status === "ready");
  const availableOrders = view === "ready" ? readyOrders : activeOrders;
  const selected = availableOrders.find((order) => order.id === selectedId) ?? availableOrders[0];
  const selectedIndex = Math.max(0, availableOrders.findIndex((order) => order.id === selected?.id));
  const page = Math.floor(selectedIndex / capacity.columns);
  const visibleOrders = availableOrders.slice(page * capacity.columns, (page + 1) * capacity.columns);
  const preparingCount = activeOrders.filter((order) => order.status === "preparing").length;
  const totals = new Map<string, number>();
  activeOrders.forEach((order) => order.items.forEach((item) => {
    if (!item.done) totals.set(item.name, (totals.get(item.name) ?? 0) + item.quantity);
  }));
  const summaryItems = [...totals];
  const summaryCapacity = capacity.columns * capacity.summaryRows;
  const summaryPage = Math.floor(Math.min(summaryIndex, Math.max(0, summaryItems.length - 1)) / summaryCapacity);
  const totalItems = [...totals.values()].reduce((sum, quantity) => sum + quantity, 0);

  function selectOrder(order: DisplayOrder) {
    selectionRef.current.selectedId = order.id;
    selectionRef.current.selectedItemId = order.items.find((item) => !item.done)?.id ?? orderEntries(order)[0] ?? "";
    setSelectedId(order.id);
    setSelectedItemId(order.items.find((item) => !item.done)?.id ?? orderEntries(order)[0] ?? "");
  }


  function reconcile(observed: DisplayOrder) {
    const entries = pending.current.filter((entry) => entry.orderId === observed.id);
    let matched = -1;
    for (let i = 0; i < entries.length && entries[i].ack; i++) if (sameKitchenState(entries[i].expected, observed)) matched = i;
    if (matched < 0) return;
    const confirmed = new Set(entries.slice(0, matched + 1));
    confirmed.forEach((entry) => clearTimeout(entry.timer));
    pending.current = pending.current.filter((entry) => !confirmed.has(entry));
    publishPending();
  }

  function failActions(sync: boolean) {
    generation.current++;
    pending.current.forEach((entry) => clearTimeout(entry.timer));
    pending.current = [];
    snapshot.current = null;
    snapshotAckPending.current = false;
    projectedRef.current = ordersRef.current;
    publishPending();
    actionPending.current = false;
    recovery.current = true;
    synchronizedRef.current = false; setSynchronized(false);
    if (sync && client.current) void client.current.send("SYNC_REQUEST", "SERVER", {}).catch(() => {});
  }

  function waitForUpdate(entry: PendingAction) {
    clearTimeout(entry.timer);
    const epoch = generation.current;
    entry.timer = setTimeout(() => {
      if (epoch !== generation.current || !pending.current.includes(entry)) return;
      if (!synchronizedRef.current || snapshot.current || snapshotAckPending.current) return;
      synchronizedRef.current = false; setSynchronized(false);
      void client.current?.send("SYNC_REQUEST", "SERVER", {}).catch((error: Error) => setMessage(error.message));
    }, 2000);
  }

  useEffect(() => {
    onFailure.current = failActions;
    pump.current = () => {
      if (actionPending.current || recovery.current || snapshot.current || snapshotAckPending.current || !synchronizedRef.current || !client.current) return;
      const entry = pending.current.find((row) => !row.sent);
      if (!entry) return;
      entry.sent = true; publishPending(); actionPending.current = true;
      const epoch = generation.current;
      void client.current.request("ORDER_ACTION", "SERVER", { order_id: entry.orderId, action: entry.action, ...(entry.action === "ITEM_DONE" ? { item_id: entry.itemId } : {}) }).then(() => {
        if (epoch !== generation.current) return;
        entry.ack = true; publishPending();
        const observed = ordersRef.current.find((row) => row.id === entry.orderId);
        if (observed) reconcile(observed);
        if (pending.current.includes(entry)) waitForUpdate(entry);
        projectedRef.current = project(ordersRef.current);
        publishPending();
        actionPending.current = false;
        pump.current();
      }).catch((error: unknown) => {
        if (epoch !== generation.current) return;
        setMessage(error instanceof Error ? error.message : "No se confirmó la acción.");
        failActions(true);
      });
    };
  });

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("preview") === "1") {
      setPreview(true);
      const initial = structuredClone(demoOrders);
      ordersRef.current = initial; projectedRef.current = project(initial);
      setOrders(initial);
      return;
    }
    const updateTimers = awaitingUpdate.current;
    const cancelActions = () => {
      generation.current++; pending.current.forEach((entry) => clearTimeout(entry.timer)); pending.current = [];
    };
    const connection = new KdsBleClient("KDS", (packet) => incoming.current(packet), (ready, info) => {
      setConnected(ready); setMessage(info);
      if (!ready) {
        onFailure.current(false); setVolume(null);
        snapshot.current = null; completedSnapshots.current.clear(); sequencedSync.current = false;
        for (const timer of awaitingUpdate.current.values()) clearTimeout(timer);
        awaitingUpdate.current.clear();
      }
    });
    client.current = connection;
    return () => {
      for (const timer of updateTimers.values()) clearTimeout(timer);
      updateTimers.clear();
      cancelActions();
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
        const acknowledge = (code?: string) => client.current?.send(code ? "ERROR" : "ACK", "SERVER", { ref: packet.id, ...(code ? { code } : { status: "OK" }) }) ?? Promise.resolve();
        const acknowledgeComplete = () => {
          snapshotAckPending.current = true;
          const epoch = generation.current;
          void acknowledge().then(() => { if (epoch !== generation.current) return; snapshotAckPending.current = false; pump.current(); }).catch((error: Error) => { if (epoch !== generation.current) return; setMessage(error.message); snapshotAckPending.current = false; failActions(true); });
        };
        const acknowledgePart = (code?: string) => { void acknowledge(code).catch((error: Error) => setMessage(error.message)); };
        const commit = (rows: DisplayOrder[]) => {
          const merged = rows.map((row) => ({ ...row, elapsedSeconds: Math.max(row.elapsedSeconds, ordersRef.current.find((existing) => existing.id === row.id)?.elapsedSeconds ?? 0) }));
          ordersRef.current = merged;
          rows.forEach(reconcile);
          pending.current.filter((entry) => entry.ack).forEach(waitForUpdate);
          publishPending();
          projectedRef.current = project(merged);
          const visible = projectedRef.current.filter((row) => selectionRef.current.view === "ready" ? row.status === "ready" : row.status !== "ready");
          if (!visible.some((row) => row.id === selectionRef.current.selectedId)) {
            if (visible[0]) selectOrder(visible[0]);
            else { selectionRef.current.selectedId = ""; selectionRef.current.selectedItemId = ""; setSelectedId(""); setSelectedItemId(""); }
          } else {
            const selected = visible.find((row) => row.id === selectionRef.current.selectedId)!;
            if (!orderEntries(selected).includes(selectionRef.current.selectedItemId) || selected.items.some((item) => item.id === selectionRef.current.selectedItemId && item.done)) selectOrder(selected);
          }
          setOrders(merged);
          recovery.current = false;
          hasSnapshot.current = true;
          snapshot.current = null;
          for (const timer of awaitingUpdate.current.values()) clearTimeout(timer);
          awaitingUpdate.current.clear();
          synchronizedRef.current = true; setSynchronized(true); setMessage("Órdenes recibidas de Comal por BLE.");
        };
        // Compatibilidad con una foto atómica antigua; una serie sin metadatos no acredita integridad.
        if (packet.data.sync_id === undefined) {
          if (sequencedSync.current) { acknowledgePart("INVALID_MSG"); return; }
          if (packet.data.reset === true && packet.data.done === true && Array.isArray(packet.data.orders) && packet.data.orders.every(valid)) { snapshotAckPending.current = true; commit(packet.data.orders); acknowledgeComplete(); }
          else { synchronizedRef.current = false; setSynchronized(false); acknowledgePart("INVALID_MSG"); }
          return;
        }
        const { sync_id: id, index, total, chunk } = packet.data;
        if (typeof id !== "string" || !id || id.length > 64 || !Number.isInteger(index) || !Number.isInteger(total) || (total as number) < 1 || (total as number) > 4096 || (index as number) < 0 || (index as number) >= (total as number) || typeof chunk !== "string" || new TextEncoder().encode(chunk).length > 384) { acknowledgePart("INVALID_MSG"); return; }
        if (completedSnapshots.current.has(id)) { acknowledgePart(); return; }
        if (snapshot.current?.id !== id) {
          if (index !== 0) { acknowledgePart("INVALID_MSG"); return; }
          snapshot.current = { id, total: total as number, chunks: new Map(), bytes: 0 };
          sequencedSync.current = true;
          synchronizedRef.current = false; setSynchronized(false);
        }
        const active = snapshot.current;
        if (active.total !== total || (active.chunks.has(index as number) && active.chunks.get(index as number) !== chunk)) { acknowledgePart("INVALID_MSG"); return; }
        if (!active.chunks.has(index as number)) {
          const bytes = new TextEncoder().encode(chunk).length;
          if (active.bytes + bytes > 1048576) { snapshot.current = null; acknowledgePart("INVALID_MSG"); return; }
          active.chunks.set(index as number, chunk); active.bytes += bytes;
        }
        if (active.chunks.size === active.total) {
          try {
            const rows: unknown = JSON.parse(Array.from({ length: active.total }, (_, part) => active.chunks.get(part)).join(""));
            if (!Array.isArray(rows) || !rows.every(valid) || new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error("Foto de órdenes inválida.");
            snapshotAckPending.current = true;
            commit(rows);
            completedSnapshots.current.add(id);
            snapshot.current = null;
          } catch { snapshot.current = null; acknowledgePart("INVALID_MSG"); return; }
        }
        if (snapshotAckPending.current) acknowledgeComplete();
        else acknowledgePart();
      } else if (packet.type === "ORDER_UPDATE" && valid(packet.data.order)) {
        const updated = packet.data.order;
        revisions.current.set(updated.id, (revisions.current.get(updated.id) ?? 0) + 1);
        clearTimeout(awaitingUpdate.current.get(updated.id)); awaitingUpdate.current.delete(updated.id);
        const current = ordersRef.current;
        const next = current.some((row) => row.id === updated.id) ? current.map((row) => row.id === updated.id ? { ...updated, elapsedSeconds: Math.max(row.elapsedSeconds, updated.elapsedSeconds) } : row) : [...current, updated];
        ordersRef.current = next;
        reconcile(updated);
        projectedRef.current = project(next);
        const visible = projectedRef.current.filter((row) => selectionRef.current.view === "ready" ? row.status === "ready" : row.status !== "ready");
        if (!visible.some((row) => row.id === selectionRef.current.selectedId)) {
          if (visible[0]) selectOrder(visible[0]);
          else { selectionRef.current.selectedId = ""; selectionRef.current.selectedItemId = ""; setSelectedId(""); setSelectedItemId(""); }
        } else {
          const selected = visible.find((row) => row.id === selectionRef.current.selectedId)!;
          if (!orderEntries(selected).includes(selectionRef.current.selectedItemId) || selected.items.some((item) => item.id === selectionRef.current.selectedItemId && item.done)) selectOrder(selected);
        }
        setOrders(next);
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
      const next = ordersRef.current.map((order) => order.status === "ready" ? order : { ...order, elapsedSeconds: order.elapsedSeconds + 1 });
      ordersRef.current = next; projectedRef.current = project(next);
      setOrders(next);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);


  useEffect(() => {
    if (volume === null) return;
    const timer = window.setTimeout(() => setVolume(null), 2000);
    return () => window.clearTimeout(timer);
  }, [volume]);

  function changeView(next: View) {
    selectionRef.current.view = next; selectionRef.current.navigationMode = "orders";
    setView(next);
    setNavigationMode("orders");
    setSummaryIndex(0);
    const first = projectedRef.current.find((order) => next === "ready" ? order.status === "ready" : order.status !== "ready");
    if (first) selectOrder(first);
    else { selectionRef.current.selectedId = ""; selectionRef.current.selectedItemId = ""; setSelectedId(""); setSelectedItemId(""); }
  }


  function updateSelected(action: Action, notice: string) {
    const current = selectionRef.current;
    const order = projectedRef.current.find((row) => row.id === current.selectedId);
    if (!order || !connected || !hasSnapshot.current || recovery.current || !client.current) return;
    const itemId = action === "ITEM_DONE" ? current.selectedItemId : undefined;
    const expected = applyAction(order, action, itemId);
    pending.current.push({ orderId: order.id, action, itemId, expected, ack: false, sent: false });
    projectedRef.current = project(ordersRef.current);
    publishPending();
    setMessage("Orden #" + order.id + ": " + notice);
    if (action === "ITEM_DONE") {
      current.selectedItemId = expected.items.find((item) => !item.done)?.id ?? orderEntries(expected)[0] ?? "";
      setSelectedItemId(current.selectedItemId);
    } else if (action === "BUMP") {
      const next = projectedRef.current.find((row) => row.status !== "ready");
      current.selectedId = next?.id ?? "";
      current.selectedItemId = next?.items.find((item) => !item.done)?.id ?? (next ? orderEntries(next)[0] : "") ?? "";
      current.navigationMode = "orders";
      setSelectedId(current.selectedId); setSelectedItemId(current.selectedItemId); setNavigationMode("orders");
    } else if (action === "RECALL") {
      current.view = "orders"; current.navigationMode = "orders";
      current.selectedItemId = expected.items.find((item) => !item.done)?.id ?? orderEntries(expected)[0] ?? "";
      setSelectedItemId(current.selectedItemId); setView("orders"); setNavigationMode("orders");
    }
    pump.current();
  }

  function startOrder() {
    const { view, selectedId } = selectionRef.current;
    const selected = projectedRef.current.find((row) => row.id === selectedId);
    if (view !== "orders" || selected?.status !== "pending") { setMessage("Selecciona una orden pendiente para iniciar."); return; }
    void updateSelected("START", "en preparación");
  }

  function completeItem() {
    const { view, selectedId, selectedItemId } = selectionRef.current;
    const selected = projectedRef.current.find((row) => row.id === selectedId);
    const selectedItem = selected?.items.find((item) => item.id === selectedItemId);
    if (view !== "orders" || selected?.status !== "preparing") { setMessage("Inicia la preparación antes de completar productos."); return; }
    if (!selectedItem || selectedItem.done) { setMessage("No hay un producto pendiente seleccionado."); return; }
    void updateSelected("ITEM_DONE", selectedItem.name + " completado");
  }

  function prioritizeOrder() {
    const { view, selectedId } = selectionRef.current;
    const selected = projectedRef.current.find((row) => row.id === selectedId);
    if (view !== "orders" || !selected || selected.status === "ready") { setMessage("Selecciona una orden activa para priorizar."); return; }
    if (selected.priority) { setMessage("La orden ya tiene prioridad."); return; }
    void updateSelected("RUSH", "prioridad asignada");
  }

  function completeOrder() {
    const { view, selectedId } = selectionRef.current;
    const selected = projectedRef.current.find((row) => row.id === selectedId);
    if (view !== "orders" || selected?.status !== "preparing") { setMessage("Inicia la preparación antes de completar la orden."); return; }
    void updateSelected("BUMP", "lista para entregar");
    setNavigationMode("orders");
  }

  function recallOrder() {
    const { view, selectedId } = selectionRef.current;
    const selected = projectedRef.current.find((row) => row.id === selectedId);
    if (view !== "ready" || selected?.status !== "ready") { setMessage("No hay una orden lista para recuperar."); return; }
    void updateSelected("RECALL", "recuperada en preparación");
    setNavigationMode("orders");
  }

  function navigate(direction: number) {
    const { view, selectedId, selectedItemId, navigationMode } = selectionRef.current;
    const availableOrders = projectedRef.current.filter((order) => view === "ready" ? order.status === "ready" : order.status !== "ready");
    const selected = availableOrders.find((order) => order.id === selectedId) ?? availableOrders[0];
    const selectedIndex = Math.max(0, availableOrders.findIndex((order) => order.id === selected?.id));
    if (view === "summary") {
      setSummaryIndex((current) => Math.max(0, Math.min(summaryItems.length - 1, current + direction)));
    } else if (selected && navigationMode === "items") {
      const entries = orderEntries(selected);
      const index = Math.max(0, entries.indexOf(selectedItemId));
      const next = entries[Math.max(0, Math.min(entries.length - 1, index + direction))] ?? "";
      selectionRef.current.selectedItemId = next; setSelectedItemId(next);
    } else {
      const next = availableOrders[Math.max(0, Math.min(availableOrders.length - 1, selectedIndex + direction))];
      if (next) selectOrder(next);
    }
  }

  // Hardware events and optional desktop keyboard shortcuts share the same selection.
  useEffect(() => {
    function handleInput(key: string) {
      if (key === "#") { setMuted(true); setMessage("Alerta sonora silenciada"); return; }
      if (!preview && (!connected || recovery.current || !hasSnapshot.current) && ["a", "b", "c", "d", "*"].includes(key)) { setMessage("Esperando sincronización con Comal."); return; }
      if (key === "arrowright" || key === "arrowdown") navigate(1);
      else if (key === "arrowleft" || key === "arrowup") navigate(-1);
      else if (key === "enter" && selectionRef.current.view !== "summary") { const next = selectionRef.current.navigationMode === "orders" ? "items" : "orders"; selectionRef.current.navigationMode = next; setNavigationMode(next); }
      else if (key === "escape") changeView("orders");
      else if (/^[1-9]$/.test(key)) {
        if (selectionRef.current.view === "summary") { setMessage("Vuelve a las órdenes con 0 para seleccionar una."); return; }
        const order = projectedRef.current.filter((row) => selectionRef.current.view === "ready" ? row.status === "ready" : row.status !== "ready")[Number(key) - 1];
        if (order) { selectOrder(order); setMessage("Orden #" + order.id + " seleccionada."); }
        else setMessage("No hay una orden en la posición " + key + ".");
      } else if (key === "a") startOrder();
      else if (key === "b") completeItem();
      else if (key === "c") prioritizeOrder();
      else if (key === "d") completeOrder();
      else if (key === "0") { const summary = selectionRef.current.view === "summary"; changeView(summary ? "orders" : "summary"); setMessage(summary ? "Órdenes activas" : "Resumen de productos"); }
      else if (key === "*") { if (selectionRef.current.view === "ready") recallOrder(); else { changeView("ready"); setMessage(projectedRef.current.some((row) => row.status === "ready") ? "Selecciona una orden y pulsa * para recuperarla." : "No hay órdenes listas para recuperar."); } }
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
            summaryItems.length ? summaryItems.slice(summaryPage * summaryCapacity, (summaryPage + 1) * summaryCapacity).map(([name, quantity], index) => <div key={name} className={cn("summary-row", summaryPage * summaryCapacity + index === Math.min(summaryIndex, summaryItems.length - 1) && "item-selected")}><LayoutList size={18} aria-hidden="true" /><span>{name}</span><strong>{quantity}</strong></div>) : <section className="empty-state"><h2>Esperando órdenes</h2></section>
          ) : visibleOrders.length === 0 ? (
            <section className="empty-state"><h2>Esperando órdenes</h2></section>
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
        {pendingCount > 0 && <span className="shrink-0 whitespace-nowrap">Pendiente de confirmación: {pendingCount}</span>}
        {muted && <BellOff size={14} aria-label="Alerta silenciada" />}
        <span className="page-indicator">Página {view === "summary" ? summaryPage + 1 : page + 1}/{Math.max(1, Math.ceil((view === "summary" ? summaryItems.length : availableOrders.length) / (view === "summary" ? summaryCapacity : capacity.columns)))}</span>
      </footer>
    </div>
  );
}
