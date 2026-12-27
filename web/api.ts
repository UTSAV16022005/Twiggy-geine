import type { Commerce } from "../src/commerce";
import type { z } from "zod";
import type { Cart, Profile, menu, historyOrder } from "../src/contracts";
import type { Turn } from "../src/agent/conversation";
export type { Cart, Profile };
export type HostCart = ReturnType<Commerce["hostCart"]>;
export type Reply = Awaited<ReturnType<Turn["run"]>>;
export type Order = z.infer<typeof historyOrder>;
type Menu = z.infer<typeof menu>;
export type Dish = Menu["dishes"][number] & { restaurant: Menu["restaurant"] };
export type Session = { token: string; email?: string };
export type Exchange = { prompt: string; reply: Reply };
export type View = "chat" | "explore" | "orders";
export type Panel =
  | "cart"
  | "account"
  | "login"
  | "signup"
  | "preferences"
  | "location"
  | "dish"
  | null;
export const cities: Profile["city"][] = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Pune",
  "Chennai",
];
export const allergies: Profile["allergens"] = [
  "peanut",
  "tree_nut",
  "dairy",
  "egg",
  "gluten",
  "shellfish",
  "soy",
];
export const diets = {
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Any diet",
};
export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
export async function request<T>(
  path: string,
  token?: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<T> {
  const r = await fetch("/api/" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (r.status === 204) return undefined as T;
  const data = await r.json().catch(() => null);
  if (!r.ok)
    throw new ApiError(
      data?.code,
      data?.message ??
        data?.issues?.[0]?.message ??
        (r.status === 429
          ? "Too many requests. Try again in a minute."
          : "Request failed. Please try again."),
    );
  return data;
}
export async function snapshot(token: string) {
  const [profile, cart, orders, menus] = await Promise.all([
    request<Profile>("profile", token),
    request<HostCart>("cart", token),
    request<Order[]>("orders", token),
    request<Menu[]>("discover", token),
  ]);
  const dishes = menus.flatMap((m) =>
    m.dishes.map((d) => ({ ...d, restaurant: m.restaurant })),
  );
  return { profile, cart, orders, dishes };
}
export type Data = Awaited<ReturnType<typeof snapshot>>;
export async function events(
  path: string,
  token: string,
  signal: AbortSignal,
  receive: (kind: string, value: unknown) => void,
  body?: unknown,
) {
  const r = await fetch("/api/" + path, {
    method: body ? "POST" : "GET",
    signal,
    body: JSON.stringify(body),
    headers: {
      Authorization: "Bearer " + token,
      Accept: "text/event-stream",
      "Content-Type": "application/json",
    },
  });
  if (!r.ok || !r.body) {
    const err = await r.json().catch(() => null);
    throw new ApiError(
      err?.code,
      err?.message ?? "Could not connect. Please try again.",
    );
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop()!;
    for (const block of blocks) {
      const [event, json] = block.split("\ndata: ");
      if (!json) continue;
      const payload = JSON.parse(json);
      if (event === "event: error") throw new Error(payload.message);
      receive(event.slice(7), payload);
    }
  }
}
export const totalItems = (cart: Cart) =>
  cart.items.reduce((n, i) => n + i.quantity, 0);
export const price = (value: number) => "₹" + value.toLocaleString("en-IN");
export const title = (name: string) => name.split(" (")[0];
export const human = (name: string) =>
  name
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (s) => s.toUpperCase());
export const featured = [
  "Paneer Butter Masala",
  "Masala Dosa",
  "Veg Hakka Noodles",
  "Gulab Jamun",
  "Veg Dum Biryani",
  "Pav Bhaji",
  "Idli Sambar",
  "Quinoa Salad",
];
export function rank(dishes: Dish[], budget: number) {
  const arranged = [...dishes].sort(
    (a, b) =>
      Number(a.price > budget) - Number(b.price > budget) ||
      b.rating - a.rating ||
      a.eta_minutes - b.eta_minutes ||
      a.price - b.price,
  );
  const uniq = new Map<string, Dish>();
  for (const d of arranged)
    if (!uniq.has(title(d.name))) uniq.set(title(d.name), d);
  const weight = (d: Dish) => {
    const i = featured.indexOf(title(d.name));
    return i < 0 ? 100 : i;
  };
  return [...uniq.values()].sort(
    (a, b) =>
      Number(a.price > budget) - Number(b.price > budget) ||
      weight(a) - weight(b),
  );
}
