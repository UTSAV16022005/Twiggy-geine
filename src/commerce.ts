import { Contributions, accepts, fits, type GuestAction } from "./groups.ts";
import { recommendDishes } from "./recommendations.ts";
import { stageMs } from "./geo.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import * as schema from "./contracts.ts";
import { requireThat, type Cart, type Profile } from "./contracts.ts";
import {
  allows,
  discover,
  destination,
  getDish,
  getRestaurant,
  menuFor,
  stricter,
  travel,
} from "./catalogue.ts";
import { digest, secret, type Store } from "./database.ts";

const restrictions = schema.cartRestrictions;
type Limits = z.infer<typeof restrictions>;
const chatLimits = restrictions.extend({
  mildOnly: z.boolean().optional(),
  unverifiedAllergy: z.boolean().optional(),
  pendingAllergens: z.array(schema.allergy).max(7).optional(),
});
export type ChatLimits = z.infer<typeof chatLimits>;
export const CHAT_TTL = 30 * 60000;

function tighten(limits: Limits, extra: Limits) {
  if (extra.max_total !== undefined)
    limits.max_total = Math.min(extra.max_total, limits.max_total ?? Infinity);
  if (extra.diet) limits.diet = stricter(limits.diet ?? "nonveg", extra.diet);
  if (extra.exclude_allergens?.length)
    limits.exclude_allergens = [
      ...new Set([
        ...(limits.exclude_allergens ?? []),
        ...extra.exclude_allergens,
      ]),
    ];
}
type Lines = Map<string, number>;
const PREVIEW_MS = 5 * 60000;
const EXTRA_THRESHOLD = 2000;

export class Commerce {
  store: Store;
  uid: string;
  private readonly session: string;
  constructor(store: Store, uid: string, session = "") {
    this.store = store;
    this.uid = uid;
    this.session = session;
  }
  // Keep approval local to the authenticated session even when an account
  // has multiple active logins. The account's cart remains shared.
  private approvalDigest(id: string) {
    return digest(this.session + ":" + id);
  }
  private get db() {
    return this.store.db;
  }
  get profile() {
    return this.store.profile(this.uid);
  }

  // A chat can start before the first cart line. Keep its safety constraints
  // separate from saved preferences, scoped to the authenticated session.
  chatLimits(): ChatLimits {
    const row = this.db
      .prepare("SELECT limits FROM chat_limits WHERE session=? AND expires>?")
      .get(this.session, this.store.now());
    return row ? chatLimits.parse(JSON.parse(String(row.limits))) : {};
  }
  setChatLimits(value: ChatLimits) {
    const limits: ChatLimits = {};
    tighten(limits, value);
    if (value.mildOnly) limits.mildOnly = true;
    if (value.unverifiedAllergy) limits.unverifiedAllergy = true;
    if (value.pendingAllergens?.length)
      limits.pendingAllergens = value.pendingAllergens;
    this.store.atomic(() => {
      const next = JSON.stringify(limits);
      const old = this.db
        .prepare("SELECT limits FROM chat_limits WHERE session=?")
        .get(this.session);
      if (next === "{}") {
        if (old)
          this.db
            .prepare("DELETE FROM chat_limits WHERE session=?")
            .run(this.session);
        return;
      }
      if (old?.limits !== next)
        this.db.prepare("DELETE FROM previews WHERE user_id=?").run(this.uid);
      this.db
        .prepare(
          "INSERT INTO chat_limits(session,limits,expires) SELECT digest,?,? FROM sessions WHERE digest=? AND user_id=? AND expires>? ON CONFLICT(session) DO UPDATE SET limits=excluded.limits, expires=excluded.expires",
        )
        .run(
          next,
          this.store.now() + CHAT_TTL,
          this.session,
          this.uid,
          this.store.now(),
        );
    });
  }
  // All logins and guests can edit the same cart. Combine active limits under
  // the write lock, including for direct IDs and confirmation redemption.
  private applyChatLimits(limits: Limits, browsing = false) {
    const now = this.store.now();
    const rows = this.db
      .prepare(
        "SELECT c.limits FROM sessions s JOIN chat_limits c ON s.digest=c.session WHERE s.user_id=? AND s.expires>? AND c.expires>?",
      )
      .all(this.uid, now, now);
    for (const row of rows) {
      const guard = chatLimits.parse(JSON.parse(String(row.limits)));
      requireThat(
        browsing ||
          (!guard.unverifiedAllergy && !guard.pendingAllergens?.length),
        "UNVERIFIED_ALLERGY",
        guard.pendingAllergens?.length
          ? "Confirm the allergen in Genie before ordering."
          : "An allergy could not be checked. Clear the cart in Genie before starting over.",
      );
      tighten(limits, guard);
    }
  }
  get menuProfile(): Profile {
    const p = this.profile;
    const { limits } = this.state();
    this.applyChatLimits(limits, true);
    return {
      ...p,
      diet: stricter(p.diet, limits.diet ?? p.diet),
      allergens: [
        ...new Set([...p.allergens, ...(limits.exclude_allergens ?? [])]),
      ],
    };
  }
  // Heat is a preference for this login. Do not turn it into a permanent
  // restriction on the shared cart or on another diner's session.
  private checkSpice(cart: Cart) {
    if (this.chatLimits().mildOnly)
      requireThat(
        cart.items.every((item) => item.spice_level <= 1),
        "SPICE_CONFLICT",
        "Choose a mild dish or change your spice preference in Genie.",
      );
    return cart;
  }
  private checkedCart() {
    const state = this.state();
    this.applyChatLimits(state.limits);
    return this.checkSpice(this.quote(state));
  }

  private state() {
    const row = this.db
      .prepare("SELECT version,constraints_json FROM users WHERE id=?")
      .get(this.uid)!;
    const lines: Lines = new Map(
      this.db
        .prepare(
          "SELECT dish_id,quantity FROM cart_items WHERE user_id=? ORDER BY rowid",
        )
        .all(this.uid)
        .map((i) => [String(i.dish_id), Number(i.quantity)]),
    );
    return {
      lines,
      version: Number(row.version),
      limits: restrictions.parse(JSON.parse(String(row.constraints_json))),
    };
  }
  private quote({
    lines,
    version,
    limits,
  }: {
    lines: Lines;
    version: number;
    limits: Limits;
  }): Cart {
    const p = this.profile;
    const diet = stricter(p.diet, limits.diet ?? p.diet);
    const excluded = [
      ...new Set([...p.allergens, ...(limits.exclude_allergens ?? [])]),
    ];
    let restaurant_id: string | null = null;
    const items = [];
    for (const [id, quantity] of lines) {
      const d = getDish(id);
      const r = getRestaurant(d.restaurant_id);
      requireThat(r.is_open, "CLOSED", "This restaurant is closed.");
      requireThat(
        r.city === p.city,
        "OUTSIDE_CITY",
        "Restaurant is outside the delivery city.",
      );
      requireThat(
        !restaurant_id || r.id === restaurant_id,
        "MIXED_CART",
        "Choose one restaurant per order.",
      );
      requireThat(
        allows(diet, d),
        "DIET_CONFLICT",
        "Dish conflicts with dietary restrictions.",
      );
      requireThat(
        !d.allergens.some((a) => excluded.includes(a)),
        "ALLERGEN_CONFLICT",
        "Dish contains an excluded allergen.",
      );
      requireThat(
        quantity >= 1 && quantity <= 100,
        "QUANTITY_LIMIT",
        "Choose between 1 and 100 portions per dish.",
      );
      restaurant_id = r.id;
      items.push({
        ...d,
        quantity,
        subtotal: d.price * quantity,
        eta_minutes: travel(p, r) + d.prep_minutes,
      });
    }
    const total = items.reduce((sum, i) => sum + i.subtotal, 0);
    requireThat(
      total <= (limits.max_total ?? Infinity),
      "TOTAL_LIMIT",
      "Cart exceeds the requested spending limit.",
    );
    const link = this.db
      .prepare("SELECT expires FROM group_links WHERE user_id=? AND expires>?")
      .get(this.uid, this.store.now());
    return {
      sharing_until:
        link && items.length
          ? new Date(Number(link.expires)).toISOString()
          : undefined,
      items,
      restaurant_id,
      total,
      version,
      budget: p.budget,
      over_budget: total > p.budget,
      eta_minutes: Math.max(0, ...items.map((i) => i.eta_minutes)),
      max_total: limits.max_total ?? null,
      diet,
      exclude_allergens: excluded,
    };
  }
  view() {
    return this.quote(this.state());
  }
  share() {
    return this.store.atomic(() => {
      const cart = this.checkedCart();
      requireThat(
        cart.restaurant_id,
        "EMPTY_CART",
        "Add the first dish before inviting friends.",
      );
      const key = secret(),
        expires = this.store.now() + 30 * 60000;
      this.db
        .prepare("INSERT OR REPLACE INTO group_links VALUES (?,?,?,?)")
        .run(this.uid, digest(key), cart.restaurant_id, expires);
      return { key, expires_at: new Date(expires).toISOString() };
    });
  }
  stopSharing() {
    this.db.prepare("DELETE FROM group_links WHERE user_id=?").run(this.uid);
  }
  private paused() {
    return !!this.db
      .prepare(
        "SELECT 1 FROM group_links l JOIN group_pauses p ON p.link=l.digest WHERE l.user_id=? AND l.expires>?",
      )
      .get(this.uid, this.store.now());
  }
  // Owner UI only. Keep guest-provided names outside the MCP/model boundary.
  hostCart() {
    return this.store.atomic(() => {
      const cart = this.view();
      return {
        ...cart,
        paused: this.paused(),
        contributions: new Contributions(this.store, this.uid).breakdown(cart),
      };
    });
  }
  pause(paused: boolean, version: number) {
    this.store.atomic(() => {
      const link = this.db
        .prepare("SELECT digest FROM group_links WHERE user_id=? AND expires>?")
        .get(this.uid, this.store.now());
      requireThat(
        link,
        "LINK_CLOSED",
        "This invitation has expired or was closed.",
        410,
      );
      const state = this.state();
      requireThat(
        state.version === version,
        "CART_CHANGED",
        "Cart changed. Review the latest portions and try again.",
      );
      if (paused)
        this.db
          .prepare("INSERT OR IGNORE INTO group_pauses VALUES(?)")
          .run(String(link.digest));
      else
        this.db
          .prepare("DELETE FROM group_pauses WHERE link=?")
          .run(String(link.digest));
      this.invalidate(state.limits);
    });
  }
  static group(
    store: Store,
    key: string,
    action: GuestAction = { action: "menu" },
    memberKey?: string,
  ) {
    return store.atomic(() => {
      const link = store.db
        .prepare(
          "SELECT user_id,restaurant_id,expires FROM group_links WHERE digest=? AND expires>?",
        )
        .get(digest(key), store.now());
      requireThat(
        link,
        "LINK_CLOSED",
        "This invitation has expired or was closed.",
        410,
      );
      const owner = new Commerce(store, String(link.user_id));
      const ledger = new Contributions(store, owner.uid);
      const member = digest(key + ":" + (memberKey ?? "anonymous"));
      const state = owner.state();
      owner.applyChatLimits(state.limits);
      const cart = owner.quote(state);
      requireThat(
        cart.restaurant_id && cart.restaurant_id === link.restaurant_id,
        "LINK_CLOSED",
        "This group is closed.",
        410,
      );
      const paused = owner.paused();
      const { restaurant, dishes } = menuFor(owner.profile, cart.restaurant_id);
      const compatible = dishes.filter(
        (d) =>
          allows(cart.diet, d) &&
          !d.allergens.some((a) => cart.exclude_allergens.includes(a)) &&
          accepts(d, action.preferences),
      );
      if (action.action !== "menu") {
        requireThat(!paused, "GROUP_PAUSED", "The host paused guest edits.");
        requireThat(
          action.version === cart.version,
          "CART_CHANGED",
          "The cart changed. Refresh before editing.",
        );
        requireThat(
          memberKey ||
            (action.action === "add" && action.nickname === undefined),
          "MEMBER_REQUIRED",
          "Open your original invitation tab to edit your portions.",
          403,
        );
        if (action.action === "add") {
          requireThat(
            compatible.some((d) => d.id === action.dish_id),
            "NOT_AVAILABLE",
            "Choose a dish from this group menu.",
          );
          state.lines.set(
            action.dish_id,
            (state.lines.get(action.dish_id) ?? 0) + 1,
          );
        } else if (action.action === "remove") {
          const n = state.lines.get(action.dish_id);
          requireThat(
            n,
            "NOT_YOURS",
            "You can only remove a portion you added.",
          );
          requireThat(
            n > 1 || state.lines.size > 1,
            "LAST_ITEM",
            "Only the host can clear the final portion.",
          );
          if (n === 1) state.lines.delete(action.dish_id);
          else state.lines.set(action.dish_id, n - 1);
        }
        ledger.update(member, action);
        state.version++;
        owner.quote(state);
        owner.save(state.lines, state.limits);
      }
      const current = action.action === "menu" ? cart : owner.quote(state);
      const mine = memberKey ? ledger.mine(member) : undefined;
      const conflict = !!mine && !fits(mine, action.preferences);
      return {
        restaurant: restaurant.name,
        version: current.version,
        paused,
        mine,
        conflict,
        expires_at: new Date(Number(link.expires)).toISOString(),
        dishes: compatible.map(
          ({ id, name, allergens, price, veg_type, spice_level }) => ({
            id,
            name,
            allergens,
            price,
            veg_type,
            spice_level,
            available:
              !paused &&
              !conflict &&
              (current.max_total === null ||
                current.total + price <= current.max_total) &&
              (mine?.subtotal ?? 0) + price <=
                (action.preferences?.limit ?? Infinity) &&
              (state.lines.get(id) ?? 0) < 100,
          }),
        ),
      };
    });
  }
  private invalidate(limits: Limits) {
    this.db
      .prepare(
        "UPDATE users SET version=version+1,constraints_json=? WHERE id=?",
      )
      .run(JSON.stringify(limits), this.uid);
    this.db.prepare("DELETE FROM previews WHERE user_id=?").run(this.uid);
  }
  private save(lines: Lines, limits: Limits) {
    new Contributions(this.store, this.uid).reconcile(lines);
    if (!lines.size) this.stopSharing();
    this.invalidate(lines.size ? limits : {});
    this.db.prepare("DELETE FROM cart_items WHERE user_id=?").run(this.uid);
    const insert = this.db.prepare("INSERT INTO cart_items VALUES(?,?,?)");
    for (const [id, quantity] of lines) insert.run(this.uid, id, quantity);
  }
  private modify(
    edit: (lines: Lines, version: number) => void,
    extra: Limits = {},
    validate?: (cart: Cart) => void,
  ) {
    return this.store.atomic(() => {
      const state = this.state();
      const prior = new Map(state.lines);
      edit(state.lines, state.version);
      if (!state.lines.size) state.limits = {};
      else {
        this.applyChatLimits(state.limits);
        tighten(state.limits, extra);
      }
      state.version++;
      const result = this.quote(state);
      // Existing hot items can always be removed after the preference changes.
      if (
        result.items.some((item) => item.quantity > (prior.get(item.id) ?? 0))
      )
        this.checkSpice(result);
      validate?.(result);
      this.save(state.lines, state.limits);
      return result;
    });
  }
  changeProfile(p: Profile) {
    return this.store.atomic(() => {
      this.stopSharing();
      this.db
        .prepare("UPDATE users SET profile=? WHERE id=?")
        .run(JSON.stringify(p), this.uid);
      const state = this.state();
      // A stricter profile must never leave a conflicting item in the cart.
      let cartCleared = false;
      try {
        this.quote(state);
        this.invalidate(state.limits);
      } catch (error) {
        if (!(error instanceof schema.Problem)) throw error;
        this.save(new Map(), {});
        cartCleared = true;
      }
      return { profile: p, cart_cleared: cartCleared };
    });
  }
  add(a: z.infer<typeof schema.add>) {
    return this.modify((lines, version) => {
      // Verify the offered cart under the same write lock as the addition.
      requireThat(
        a.expected_version === undefined || a.expected_version === version,
        "CART_CHANGED",
        "The cart changed. Request a fresh suggestion.",
      );
      lines.set(a.dish_id, (lines.get(a.dish_id) ?? 0) + a.quantity);
    }, a);
  }
  set(
    id: string,
    quantity: number,
    extra: Limits = {},
    expectedVersion?: number,
  ) {
    return this.modify((lines, version) => {
      if (expectedVersion !== undefined)
        requireThat(
          version === expectedVersion,
          "CART_CHANGED",
          "Cart changed. Review the latest portions before editing.",
        );
      requireThat(lines.has(id), "NOT_FOUND", "Dish is not in the cart.", 404);
      if (quantity === 0) lines.delete(id);
      else lines.set(id, quantity);
    }, extra);
  }
  swap(id: string, replacement: string, extra: Limits = {}) {
    return this.modify((lines) => {
      const qty = lines.get(id);
      requireThat(qty, "NOT_FOUND", "Dish is not in the cart.", 404);
      lines.delete(id);
      lines.set(replacement, (lines.get(replacement) ?? 0) + qty);
    }, extra);
  }
  // Resolve each edit against one snapshot. No intermediate basket, approval
  // invalidation or group contribution is written before the final quote.
  editCart(batch: z.infer<typeof schema.cartBatch>) {
    return this.modify(
      (lines, version) => {
        requireThat(
          batch.expected_version === version,
          "CART_CHANGED",
          "Review the latest cart before editing.",
        );
        const touched = new Set<string>();
        function claim(id: string) {
          requireThat(
            !touched.has(id),
            "CONFLICTING_EDITS",
            "Use one edit per dish.",
          );
          touched.add(id);
        }
        for (const change of batch.changes) {
          const id = change.dish_id;
          claim(id);
          const qty = lines.get(id);
          if (change.action === "add") {
            lines.set(id, (qty ?? 0) + change.quantity);
            continue;
          }
          requireThat(qty, "NOT_FOUND", "Dish is not in the cart.", 404);
          if (change.action === "set") lines.set(id, change.quantity);
          else {
            lines.delete(id);
            if (change.action === "swap") {
              claim(change.replacement_id);
              lines.set(
                change.replacement_id,
                (lines.get(change.replacement_id) ?? 0) + qty,
              );
            }
          }
        }
      },
      batch,
      (cart) => this.validateSelection(cart, batch),
    );
  }
  private validateSelection(
    cart: Cart,
    limits: { max_spice?: number; max_eta_minutes?: number },
  ) {
    this.checkSpice(cart);
    requireThat(
      cart.items.every(
        (d) =>
          d.spice_level <= (limits.max_spice ?? 5) &&
          d.eta_minutes <= (limits.max_eta_minutes ?? Infinity),
      ),
      "CONSTRAINT_CONFLICT",
      "The cart exceeds the requested spice level or delivery time.",
    );
  }
  private priorPortions(yesterday: boolean) {
    // India has a fixed UTC+05:30 offset. Use calendar boundaries, not a
    // sliding 24-hour interval, even when the server runs in another zone.
    const day = 86400000,
      offset = 330 * 60000,
      now = this.store.now();
    const today = Math.floor((now + offset) / day) * day - offset;
    const rows = this.db
      .prepare(
        "SELECT * FROM orders WHERE user_id=? AND cancelled IS NULL AND created>=? AND created<? ORDER BY created DESC,rowid DESC",
      )
      .iterate(
        this.uid,
        yesterday ? today - day : 0,
        yesterday ? today : now + 1,
      );
    for (const row of rows) {
      const order = schema.historyOrder.parse(this.orderSnapshot(row));
      const items = order.contributions
        ? (order.contributions.find((person) => person.number === 0)?.items ??
          [])
        : order.items.map((i) => ({ dish_id: i.id, quantity: i.quantity }));
      if (items.length) return items;
    }
    throw new schema.Problem("NO_PRIOR_ORDER", "No matching personal order.");
  }
  restoreCart(input: z.infer<typeof schema.restore>) {
    return this.modify(
      (lines, version) => {
        requireThat(
          input.expected_version === version,
          "CART_CHANGED",
          "Review the latest basket.",
        );
        requireThat(
          !this.db
            .prepare("SELECT 1 FROM group_links WHERE user_id=? AND expires>?")
            .get(this.uid, this.store.now()) &&
            !this.db
              .prepare("SELECT 1 FROM group_people WHERE user_id=?")
              .get(this.uid),
          "SHARED_CART",
          "Cannot restore over a group cart.",
        );
        const { source } = input;
        requireThat(
          source.kind === "selection" || !lines.size,
          "CART_NOT_EMPTY",
          "Review the existing basket before repeating an order.",
        );
        const items =
          source.kind === "selection"
            ? source.items
            : this.priorPortions(source.kind === "yesterday");
        const milder = source.kind !== "selection" && source.milder;
        const profile = this.menuProfile;
        const menu = menuFor(profile, getDish(items[0].dish_id).restaurant_id);
        const originalDishId = lines.keys().next().value;
        requireThat(
          !originalDishId ||
            getDish(originalDishId).restaurant_id === menu.restaurant.id,
          "MIXED_CART",
          "Cannot switch restaurants during restoration.",
        );
        let reduced = false;
        lines.clear();
        for (const { dish_id, quantity } of items) {
          const original = getDish(dish_id);
          requireThat(
            original.restaurant_id === menu.restaurant.id,
            "MIXED_CART",
            "Choose one restaurant.",
          );
          let id = dish_id;
          if (milder && original.spice_level > 0) {
            const current = menu.dishes
              .filter(
                (d) =>
                  d.name.split(" (")[0] === original.name.split(" (")[0] &&
                  d.spice_level < original.spice_level &&
                  d.spice_level <= (input.max_spice ?? 5) &&
                  d.eta_minutes <= (input.max_eta_minutes ?? Infinity) &&
                  !d.allergens.some((a) =>
                    input.exclude_allergens?.includes(a),
                  ) &&
                  allows(input.diet ?? profile.diet, d),
              )
              .sort(
                (a, b) =>
                  a.spice_level - b.spice_level ||
                  a.price - b.price ||
                  b.rating - a.rating,
              )[0];
            requireThat(
              current,
              "NO_MILDER_VARIANT",
              "No milder version of this dish.",
            );
            id = current.id;
            reduced = true;
          }
          requireThat(
            milder || !lines.has(id),
            "CONFLICTING_EDITS",
            "Use one quantity per dish.",
          );
          lines.set(id, (lines.get(id) ?? 0) + quantity);
        }
        requireThat(
          !milder || reduced,
          "NO_MILDER_VARIANT",
          "Already at minimum spice.",
        );
      },
      input,
      (cart) => this.validateSelection(cart, input),
    );
  }
  clear() {
    return this.modify((lines) => lines.clear());
  }
  private issue(c: Cart, second: boolean) {
    const confirmation_id = secret();
    const expires = this.store.now() + PREVIEW_MS;
    this.db
      .prepare("INSERT OR REPLACE INTO previews VALUES (?,?,?,?,?,?)")
      .run(
        this.uid,
        this.approvalDigest(confirmation_id),
        c.version,
        c.total,
        expires,
        Number(second),
      );
    return { confirmation_id, expires_at: new Date(expires).toISOString() };
  }
  preview(expectedVersion?: number) {
    return this.store.atomic(() => {
      const c = this.checkedCart();
      requireThat(
        expectedVersion === undefined || expectedVersion === c.version,
        "CART_CHANGED",
        "Review the latest cart.",
      );
      requireThat(
        c.items.length,
        "EMPTY_CART",
        "Add a dish before previewing.",
      );
      const p = this.profile;
      return {
        ...c,
        ...this.issue(c, false),
        requires_extra_confirmation: c.total > EXTRA_THRESHOLD || c.over_budget,
        city: p.city,
        address: p.address ?? p.city,
        message:
          "Show the cart, total and delivery address. Wait for explicit approval before calling place_order.",
      };
    });
  }
  place(id: string): z.infer<typeof schema.placed> {
    return this.store.atomic(() => {
      const row = this.db
        .prepare("SELECT * FROM previews WHERE user_id=? AND digest=?")
        .get(this.uid, this.approvalDigest(id));
      requireThat(
        row,
        "INVALID_CONFIRMATION",
        "Preview the current cart and ask for approval.",
      );
      const now = this.store.now();
      requireThat(
        Number(row.expires) > now,
        "EXPIRED_CONFIRMATION",
        "Preview expired. Request a new preview.",
      );
      const c = this.checkedCart();
      requireThat(
        c.items.length && row.version === c.version && row.total === c.total,
        "STALE_CONFIRMATION",
        "Cart changed. Request a new preview.",
      );
      if ((c.total > EXTRA_THRESHOLD || c.over_budget) && !row.second) {
        return {
          status: "CONFIRM_AGAIN",
          total: c.total,
          ...this.issue(c, true),
          message:
            "Total ₹" +
            c.total +
            " exceeds " +
            [
              c.over_budget ? "your ₹" + c.budget + " budget" : "",
              c.total > EXTRA_THRESHOLD ? "₹2,000" : "",
            ]
              .filter(Boolean)
              .join(" and ") +
            ". Ask again and wait for a second explicit approval before placing.",
        };
      }
      const p = this.profile;
      const order_id = randomUUID();
      const { lat, lng, name } = getRestaurant(c.items[0].restaurant_id);
      const snapshot = {
        contributions: new Contributions(this.store, this.uid).breakdown(c),
        route: {
          restaurant: { lat, lng, name },
          destination: destination(p),
          pinned: !!p.coordinates,
        },
        items: c.items,
        total: c.total,
        eta_minutes: c.eta_minutes,
        city: p.city,
        address: p.address ?? p.city,
      };
      this.db
        .prepare("INSERT INTO orders VALUES(?,?,?,NULL,?)")
        .run(order_id, this.uid, now, JSON.stringify(snapshot));
      this.save(new Map(), {});
      return {
        order_id,
        status: "PLACED",
        total: c.total,
        message: "Order placed.",
      };
    });
  }
  recommend(input: schema.RecommendationRequest) {
    return recommendDishes(
      this.profile,
      this.checkedCart(),
      input,
      input.use_history ? this.history() : [],
      new Date(this.store.now()),
    );
  }
  usual() {
    // Count orders, not portions. Map insertion order breaks ties by recency.
    const count = new Map<string, number>();
    for (const order of this.history()) {
      if (order.status === "CANCELLED") continue;
      for (const item of order.items)
        count.set(item.id, (count.get(item.id) ?? 0) + 1);
    }
    if (!count.size) return { favorites: [] };
    const live = new Map(
      discover(this.menuProfile).flatMap(({ restaurant, dishes }) =>
        dishes.map(
          (dish) =>
            [
              dish.id,
              {
                dish,
                restaurant_name: restaurant.name,
                restaurant_rating: restaurant.rating,
                cuisine: restaurant.cuisine,
              },
            ] as const,
        ),
      ),
    );
    const favorites = Array.from(count)
      .flatMap(([id, order_count]) => {
        const current = live.get(id);
        return current ? [{ ...current, order_count }] : [];
      })
      .sort((a, b) => b.order_count - a.order_count);
    return { favorites };
  }
  history() {
    return this.db
      .prepare(
        "SELECT * FROM orders WHERE user_id=? ORDER BY created DESC, rowid DESC LIMIT 50",
      )
      .all(this.uid)
      .map((row) => schema.historyOrder.parse(this.orderSnapshot(row)));
  }
  track(id: string): z.infer<typeof schema.order> {
    const row = this.db
      .prepare("SELECT * FROM orders WHERE user_id=? AND id=?")
      .get(this.uid, id);
    requireThat(row, "NOT_FOUND", "Order not found.", 404);
    return schema.order.parse(this.orderSnapshot(row));
  }
  private orderSnapshot(row: Record<string, unknown>) {
    const elapsed = this.store.now() - Number(row.created);
    const index = Math.max(
      0,
      Math.min(schema.stages.length - 1, Math.floor(elapsed / stageMs)),
    );
    return {
      ...JSON.parse(String(row.snapshot)),
      order_id: String(row.id),
      created_at: new Date(Number(row.created)).toISOString(),
      status: row.cancelled !== null ? "CANCELLED" : schema.stages[index],
    };
  }
  cancel(id: string) {
    return this.store.atomic(() => {
      const order = this.track(id);
      if (order.status === "CANCELLED") return order;
      requireThat(
        ["PLACED", "ACCEPTED"].includes(order.status),
        "TOO_LATE",
        "Preparation has started. Cancellation is closed.",
      );
      this.db
        .prepare("UPDATE orders SET cancelled=? WHERE user_id=? AND id=?")
        .run(this.store.now(), this.uid, id);
      return this.track(id);
    });
  }
}
