// Local display data only; no transport or server model is defined here.
export type DisplayOrder = {
  id: string;
  source: string;
  status: "pending" | "preparing" | "ready";
  priority: boolean;
  elapsedSeconds: number;
  note?: string;
  items: { id: string; name: string; quantity: number; note?: string; done: boolean }[];
};

export const demoOrders: DisplayOrder[] = [
  {
    id: "024", source: "Mesa 3", status: "preparing", priority: false, elapsedSeconds: 745,
    note: "Llevar todo junto a la mesa.",
    items: [
      { id: "24-1", name: "Tacos de bistec", quantity: 3, note: "Sin cebolla", done: false },
      { id: "24-2", name: "Quesadilla de queso", quantity: 1, done: false },
      { id: "24-3", name: "Agua de jamaica", quantity: 2, done: true },
    ],
  },
  {
    id: "025", source: "De paso · 8", status: "pending", priority: true, elapsedSeconds: 462,
    note: "Para llevar. Salsa aparte.",
    items: [
      { id: "25-1", name: "Tacos al pastor", quantity: 4, note: "Con piña", done: false },
      { id: "25-2", name: "Agua de horchata", quantity: 1, done: false },
    ],
  },
  {
    id: "026", source: "Mesa 1", status: "pending", priority: false, elapsedSeconds: 185,
    items: [
      { id: "26-1", name: "Tacos de bistec", quantity: 2, done: false },
      { id: "26-2", name: "Quesadilla de queso", quantity: 2, done: false },
    ],
  },
  {
    id: "023", source: "Mesa 2", status: "ready", priority: false, elapsedSeconds: 560,
    items: [{ id: "23-1", name: "Tacos al pastor", quantity: 3, done: true }],
  },
];
