import { z } from "zod";
import { getDish, allows } from "./catalogue.ts";
import {
  profile,
  dish,
  requireThat,
  type Cart,
  type Contribution,
} from "./contracts.ts";
import type { Store } from "./database.ts";

export const guestKey = z.string().regex(/^[a-f0-9]{64}$/);
export const guestFilters = z.strictObject({
  diet: profile.shape.diet,
  allergens: profile.shape.allergens,
  limit: z.int().min(0).max(10_000_000).optional(),
});
const base = { preferences: guestFilters.optional() };
const write = {
  ...base,
  version: z.int().nonnegative(),
  nickname: z
    .string()
    .trim()
    .max(28)
    .regex(/^[\p{L}\p{M}\p{N} .'’_-]*$/u)
    .optional(),
};
export const guestAction = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("menu") }),
  z.strictObject({
    ...write,
    action: z.literal("add"),
    dish_id: dish.shape.id,
  }),
  z.strictObject({
    ...write,
    action: z.literal("remove"),
    dish_id: dish.shape.id,
  }),
  z.strictObject({ ...write, action: z.literal("ready"), ready: z.boolean() }),
]);
export type GuestAction = z.infer<typeof guestAction>;
export type Filters = z.infer<typeof guestFilters>;

type Entry = {
  member: string;
  number: number;
  nickname: string;
  ready: boolean;
  portions: Map<string, number>;
};
function describe(entry: Entry): Contribution {
  const items = Array.from(entry.portions, ([dish_id, quantity]) => {
    const { name, price } = getDish(dish_id);
    return { dish_id, name, quantity, subtotal: price * quantity };
  });
  return {
    number: entry.number,
    nickname: entry.nickname,
    ready: entry.ready,
    items,
    subtotal: items.reduce((sum, i) => sum + i.subtotal, 0),
  };
}
export function accepts(d: ReturnType<typeof getDish>, f?: Filters) {
  return (
    !f ||
    (allows(f.diet, d) && !d.allergens.some((a) => f.allergens.includes(a)))
  );
}
export function fits(mine: Contribution, f?: Filters) {
  return (
    mine.subtotal <= (f?.limit ?? Infinity) &&
    mine.items.every((i) => accepts(getDish(i.dish_id), f))
  );
}

// Only guest portions are stored. The balance of each cart line belongs to
// the host. All writes happen inside the owning Commerce transaction.
export class Contributions {
  private store: Store;
  private uid: string;
  constructor(store: Store, uid: string) {
    this.store = store;
    this.uid = uid;
  }
  private entries(): Entry[] {
    return this.store.db
      .prepare("SELECT * FROM group_people WHERE user_id=? ORDER BY number")
      .all(this.uid)
      .map((r) => ({
        member: String(r.member),
        number: Number(r.number),
        nickname: String(r.nickname),
        ready: !!r.ready,
        portions: new Map<string, number>(JSON.parse(String(r.portions))),
      }));
  }
  private put(entry: Entry) {
    if (!entry.portions.size) {
      this.store.db
        .prepare("DELETE FROM group_people WHERE user_id=? AND member=?")
        .run(this.uid, entry.member);
      return;
    }
    this.store.db
      .prepare(
        `INSERT INTO group_people(user_id,member,number,nickname,portions,ready) VALUES(?,?,?,?,?,?)
   ON CONFLICT(user_id,member) DO UPDATE SET nickname=excluded.nickname,portions=excluded.portions,ready=excluded.ready`,
      )
      .run(
        this.uid,
        entry.member,
        entry.number,
        entry.nickname,
        JSON.stringify([...entry.portions]),
        Number(entry.ready),
      );
  }
  mine(member: string) {
    const existing = this.entries().find((e) => e.member === member);
    return existing ? describe(existing) : undefined;
  }
  update(member: string, a: Exclude<GuestAction, { action: "menu" }>) {
    const all = this.entries();
    const existing = all.find((e) => e.member === member);
    requireThat(
      existing || a.action === "add",
      "NOT_YOURS",
      "You can only edit your own portions.",
    );
    const entry: Entry = existing ?? {
      member,
      number: (all.at(-1)?.number ?? 0) + 1,
      nickname: "",
      ready: false,
      portions: new Map(),
    };
    if (a.nickname !== undefined) entry.nickname = a.nickname;
    if (a.action === "ready") entry.ready = a.ready;
    else {
      const n = entry.portions.get(a.dish_id) ?? 0;
      requireThat(
        n > 0 || a.action === "add",
        "NOT_YOURS",
        "You can only remove a portion you added.",
      );
      const next = n + (a.action === "add" ? 1 : -1);
      if (next) entry.portions.set(a.dish_id, next);
      else entry.portions.delete(a.dish_id);
      entry.ready = false;
    }
    if (a.action === "add" || (a.action === "ready" && a.ready))
      requireThat(
        fits(describe(entry), a.preferences),
        "PERSONAL_LIMIT",
        "Check your personal spending limit and food preferences.",
      );
    this.put(entry);
  }
  // An owner can lower a combined quantity. Keep guest claims up to the
  // new quantity in join order. Removing a dish never transfers its claims.
  reconcile(lines: Map<string, number>) {
    if (!lines.size) {
      this.store.db
        .prepare("DELETE FROM group_people WHERE user_id=?")
        .run(this.uid);
      return;
    }
    const remaining = new Map(lines);
    for (const entry of this.entries()) {
      let changed = false;
      for (const [id, n] of entry.portions) {
        const available = remaining.get(id) ?? 0;
        const kept = Math.min(n, available);
        remaining.set(id, available - kept);
        if (kept === n) continue;
        changed = true;
        if (kept) entry.portions.set(id, kept);
        else entry.portions.delete(id);
      }
      if (changed) {
        entry.ready = false;
        this.put(entry);
      }
    }
  }
  breakdown(cart: Cart) {
    const people = this.entries();
    if (!people.length) return undefined;
    const host = new Map(cart.items.map((i) => [i.id, i.quantity]));
    for (const person of people)
      for (const [id, n] of person.portions) {
        const balance = (host.get(id) ?? 0) - n;
        requireThat(balance >= 0, "CART_CHANGED", "Refresh the shared cart.");
        if (balance) host.set(id, balance);
        else host.delete(id);
      }
    const shares = people.map(describe);
    if (host.size)
      shares.unshift(
        describe({
          member: "",
          number: 0,
          nickname: "Host",
          ready: false,
          portions: host,
        }),
      );
    requireThat(
      shares.reduce((n, p) => n + p.subtotal, 0) === cart.total,
      "CART_CHANGED",
      "Refresh the shared cart.",
    );
    return shares;
  }
}
