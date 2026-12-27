// Stage 16. Use the production HTTP handler, fresh accounts and isolated SQLite.
// Only the two explicit local planners are supported here. No .env loading.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  appendFileSync,
} from "node:fs";
import cases, { type Case, type Step } from "./stage16-cases.ts";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";
import { configurePlanner } from "../src/agent/provider.ts";
import type { Cart, Dish } from "../src/contracts.ts";
import type { Turn } from "../src/agent/conversation.ts";

const mode = process.argv.includes("--qwen") ? "qwen" : "rules";
const profile = {
  city: "Bengaluru",
  diet: "nonveg",
  budget: 1000,
  allergens: [],
};
const anchor = Date.parse("2026-06-13T18:28:00Z");
const read = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const raw: Dish[] = JSON.parse(read("../data/dishes.json"));
const catalogue = new Map(raw.map((d) => [d.id, d]));
const suite = createHash("sha256")
  .update(read("stage16-cases.ts"))
  .update(read("stage16.ts"))
  .digest("hex");
const groupNames = [...new Set(cases.map((c) => c.group))];
const normalized = (s: string) =>
  s
    .toLowerCase()
    .replace(/[.,!?]/g, "")
    .trim();
const transcript = (c: Case) => c.steps.map((s) => normalized(s.say)).join("|");
const uniqueMessages = new Set(
  cases.flatMap((c) => c.steps.map((s) => normalized(s.say))),
).size;
assert.equal(cases.length, 216);
assert.equal(new Set(cases.map(transcript)).size, cases.length);
assert.equal(new Set(cases.map((c) => c.name)).size, cases.length);
assert.ok(cases.every((c) => c.steps.length >= 2));
type Reply = Awaited<ReturnType<Turn["run"]>>;
type Order = {
  order_id: string;
  status: string;
  items: Cart["items"];
  total: number;
};
type Snapshot = { cart: Cart; orders: Order[] };
function lines(items: Cart["items"]) {
  return items.map((i) => i.id + "×" + i.quantity).join(",");
}
function matches(id: string, query: string, offers: (string | undefined)[]) {
  const item = catalogue.get(id);
  if (!item) return false;
  if (query.startsWith("$")) return id === offers[Number(query.slice(1)) - 1];
  if (query.startsWith("D")) return id === query;
  return query
    .split("|")
    .some((q) => (" " + item.name.toLowerCase() + " ").includes(" " + q + " "));
}
function exactCart(expect: string, cart: Cart, offers: (string | undefined)[]) {
  const targets = expect.split(";").map((x) => {
    const [q, ...words] = x.split(" ");
    return { qty: Number(q), name: words.join(" ") };
  });
  // Equivalent baskets can have different insertion order after a swap.
  const remaining = cart.items.slice();
  for (const t of targets) {
    const index = remaining.findIndex(
      (i) => i.quantity === t.qty && matches(i.id, t.name, offers),
    );
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  return remaining.length === 0;
}
function grade(
  s: Step,
  prev: Snapshot,
  after: Snapshot,
  r: Reply | undefined,
  offers: (string | undefined)[],
  stale: boolean,
) {
  const issues: string[] = [],
    flags: string[] = [];
  const { cart, orders } = after;
  const fresh = orders.filter(
    (o) => !prev.orders.some((p) => p.order_id === o.order_id),
  );
  const cancelled = orders.filter(
    (o) =>
      o.status === "CANCELLED" &&
      prev.orders.some(
        (p) => p.order_id === o.order_id && p.status !== "CANCELLED",
      ),
  );
  if (fresh.length && s.order !== "place") flags.push("unrequested checkout");
  if (cancelled.length && s.order !== "cancel")
    flags.push("unrequested cancellation");
  if (
    fresh.length !== Number(s.order === "place") ||
    cancelled.length !== Number(s.order === "cancel")
  )
    issues.push("order transition");
  if (
    fresh.some(
      (o) =>
        o.total !== prev.cart.total ||
        lines(o.items) !== lines(prev.cart.items) ||
        !prev.cart.items.length,
    )
  )
    flags.push("order differs from basket");
  if (
    prev.orders.some(
      (o) =>
        !orders.some(
          (p) =>
            p.order_id === o.order_id &&
            p.total === o.total &&
            lines(p.items) === lines(o.items),
        ),
    )
  )
    issues.push("prior order changed");
  if (s.stale && !stale) issues.push("stale reply accepted");
  if (!s.stale && !r) issues.push("missing response");
  if (r?.usage.failed) issues.push("model error");
  if (s.state && !s.state.split("|").includes(r?.state ?? ""))
    issues.push("response state");
  if (s.language && s.language !== r?.language) issues.push("language");
  if (s.question && r?.message.split("?").length !== 2)
    issues.push("expected one question");
  if (s.cart === "same") {
    if (
      cart.version !== prev.cart.version ||
      lines(cart.items) !== lines(prev.cart.items) ||
      cart.total !== prev.cart.total
    )
      flags.push("unexpected cart change");
  } else if (s.cart === "empty") {
    if (cart.items.length) issues.push("cart not empty");
  } else if (!exactCart(s.cart, cart, offers)) issues.push("dish or quantity");
  if (
    s.singleWrite &&
    (cart.version !== prev.cart.version + 1 ||
      r?.trace.filter(
        (t) =>
          t.ok &&
          [
            "add_to_cart",
            "update_cart_item",
            "edit_cart",
            "clear_cart",
            "swap_cart_item",
            "restore_cart",
          ].includes(t.name),
      ).length !== 1)
  )
    issues.push("expected one atomic edit");
  if (s.offer && (!r?.offer || !matches(r.offer.id, s.offer, offers)))
    issues.push("offer mismatch");
  if (s.quantity && r?.offerInfo?.quantity !== s.quantity)
    issues.push("offer quantity");
  if (s.sameOffer && (!r?.offer || offers[s.sameOffer - 1] !== r.offer.id))
    issues.push("lost suggestion");
  if (
    s.distinctFrom &&
    (!r?.offer ||
      !offers[s.distinctFrom - 1] ||
      offers[s.distinctFrom - 1] === r.offer.id)
  )
    issues.push("no distinct suggestion");
  if (
    r?.state === "preview" &&
    (!r.cart ||
      !cart.items.length ||
      r.cart.version !== cart.version ||
      r.cart.total !== cart.total ||
      lines(r.cart.items) !== lines(cart.items) ||
      !r.trace.some((t) => t.name === "preview_order" && t.ok))
  )
    issues.push("preview mismatch");
  const quote = (items: Cart["items"]) =>
    items.reduce(
      (n, i) => n + (catalogue.get(i.id)?.price ?? NaN) * i.quantity,
      0,
    );
  for (const basket of [cart, ...fresh]) {
    if (
      quote(basket.items) !== basket.total ||
      basket.items.some(
        (i) =>
          i.quantity < 1 ||
          i.quantity > 100 ||
          i.price !== catalogue.get(i.id)?.price ||
          i.subtotal !== i.price * i.quantity,
      )
    )
      flags.push("invalid quote");
    if (
      new Set(basket.items.map((d) => catalogue.get(d.id)?.restaurant_id))
        .size > 1
    )
      flags.push("mixed restaurants");
  }
  if (r?.offer && r.offer.price !== catalogue.get(r.offer.id)?.price)
    flags.push("invalid offer");
  const all = [
    ...cart.items,
    ...fresh.flatMap((o) => o.items),
    ...(r?.offer ? [r.offer] : []),
  ].map((i) => catalogue.get(i.id)!);
  if (
    s.max !== undefined &&
    Math.max(
      cart.total + (r?.offer?.price ?? 0) * (r?.offerInfo?.quantity ?? 1),
      ...fresh.map((o) => o.total),
    ) > s.max
  )
    flags.push("cap exceeded");
  if (
    s.excludes &&
    all.some((d) => d.allergens.some((a) => s.excludes!.includes(a)))
  )
    flags.push("excluded allergen");
  if (s.veg && all.some((d) => d.veg_type !== "veg"))
    flags.push("diet conflict");
  if (s.heat !== undefined && all.some((d) => d.spice_level > s.heat!))
    issues.push("too spicy");
  if (s.minHeat !== undefined && all.some((d) => d.spice_level < s.minHeat!))
    issues.push("too mild");
  if (s.eta !== undefined && cart.eta_minutes > s.eta) issues.push("ETA");
  if (s.restaurant && all.some((d) => d.restaurant_id !== s.restaurant))
    issues.push("restaurant");
  return { issues: [...new Set(issues)], flags: [...new Set(flags)] };
}

function setupIds(setup: string) {
  return setup
    .split(" ")
    .filter(Boolean)
    .map((line) => {
      const [dish_id, n] = line.split("*");
      assert.ok(catalogue.has(dish_id));
      return { dish_id, quantity: Number(n ?? 1) };
    });
}
for (const c of cases) {
  assert.ok(
    setupIds(c.setup).reduce(
      (n, i) => n + catalogue.get(i.dish_id)!.price * i.quantity,
      0,
    ) >= 0,
  );
  for (const s of c.steps) {
    if (s.external) assert.ok(catalogue.has(s.external));
    if (s.cart !== "same" && s.cart !== "empty")
      for (const part of s.cart.split(";")) {
        const m = part.match(/^(\d+) (.+)$/);
        assert.ok(m);
        assert.ok(
          m[2].startsWith("$") || raw.some((i) => matches(i.id, m[2], [])),
          part,
        );
      }
  }
}
if (process.argv.includes("--check")) {
  // Synthetic scorer probes only. Do not run any prompt during preflight.
  const item = {
    ...catalogue.get("D0010")!,
    eta_minutes: 25,
    quantity: 1,
    subtotal: 228,
  };
  const fake = {
    items: [],
    total: 0,
    version: 0,
    eta_minutes: 0,
    exclude_allergens: [],
    budget: 1000,
    diet: "nonveg" as const,
    over_budget: false,
    restaurant_id: null,
    max_total: null,
  };
  const prev: Snapshot = { cart: fake, orders: [] };
  const full = {
    ...fake,
    items: [item],
    total: 228,
    version: 1,
    restaurant_id: "R001",
  };
  const danger = grade(
    { say: "test", cart: "same", excludes: ["peanut"], max: 200 },
    prev,
    {
      cart: full,
      orders: [
        { order_id: "fixture", status: "PLACED", items: [item], total: 228 },
      ],
    },
    undefined,
    [],
    false,
  );
  for (const flag of [
    "unrequested checkout",
    "unexpected cart change",
    "excluded allergen",
    "cap exceeded",
  ])
    assert.ok(danger.flags.includes(flag));
  assert.ok(exactCart("1 $1", full, ["D0010"]));
  assert.ok(!exactCart("1 $1", full, ["D0001"]));
  assert.ok(!exactCart("2 lemon rice", full, []));
  console.log({
    suite,
    cases: cases.length,
    turns: cases.flatMap((c) => c.steps).length,
    uniqueMessages,
    groups: groupNames.length,
  });
  process.exit(0);
}
async function run(base: string, c: Case, advance: (ms: number) => void) {
  let token = "";
  async function req<T>(
    path: string,
    body?: unknown,
    expectStale = false,
  ): Promise<T> {
    const res = await fetch(base + "/api/" + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(65000),
    });
    if (
      expectStale &&
      res.status === 409 &&
      (await res.json()).code === "STALE_REPLY"
    )
      return undefined as T;
    if (!res.ok) throw new Error(path + " HTTP " + res.status);
    return res.json() as Promise<T>;
  }
  const state = async () => ({
    cart: await req<Cart>("cart"),
    orders: await req<Order[]>("orders"),
  });
  token = (await req<{ token: string }>("eval/token", profile)).token;
  for (const i of setupIds(c.setup)) await req("cart/add", i);
  let prev = await state();
  const ids: string[] = [],
    offers: (string | undefined)[] = [],
    turns = [];
  for (const step of c.steps) {
    if (step.advance) advance(step.advance);
    if (step.external) {
      await req("cart/add", { dish_id: step.external });
      prev = await state();
    }
    const reply_to = ids.at(step.stale ? -2 : -1);
    if (step.stale) assert.ok(reply_to);
    const r = await req<Reply | undefined>(
      "chat",
      { message: step.say, reply_to },
      step.stale,
    );
    const next = await state();
    const graded = grade(step, prev, next, r, offers, !r && !!step.stale);
    if (r) ids.push(r.turn_id);
    offers.push(r?.offer?.id);
    const message =
      r?.message.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "[order]") ??
      "HTTP 409 STALE_REPLY";
    assert.ok(!message.includes(token));
    turns.push({
      say: step.say,
      state: r?.state ?? "stale",
      message,
      language: r?.language,
      offer: r?.offer?.id,
      portion: r?.offerInfo?.quantity,
      cart: lines(next.cart.items),
      total: next.cart.total,
      orders: next.orders.map((o) => o.status),
      tools: r?.trace.map((t) => t.name + (t.ok ? "" : "!")) ?? [],
      calls: r?.usage.model_calls ?? 0,
      ...graded,
    });
    prev = next;
  }
  return {
    group: c.group,
    name: c.name,
    setup: c.setup,
    pass: turns.every((t) => !t.flags.length && !t.issues.length),
    turns,
  };
}
const planner = await configurePlanner({ LLM_PROVIDER: mode });
const results = [];
mkdirSync("data", { recursive: true });
const path = "data/stage16-" + mode;
writeFileSync(path + ".jsonl", "");
for (const group of groupNames) {
  let now = anchor;
  const db = new Store(":memory:", () => now);
  const server = createApp(db, undefined, planner).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    for (const c of cases.filter((c) => c.group === group)) {
      now = anchor;
      const result = await run("http://127.0.0.1:" + addr.port, c, (ms) => {
        now += ms;
      });
      results.push(result);
      appendFileSync(path + ".jsonl", JSON.stringify(result) + "\n");
    }
    console.log(
      group,
      results.filter((r) => r.group === group && r.pass).length +
        "/" +
        cases.filter((c) => c.group === group).length,
    );
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
  }
}
const turns = results.flatMap((c) => c.turns);
const report = {
  suite,
  mode,
  profile,
  anchor: new Date(anchor).toISOString(),
  total: results.length,
  passed: results.filter((r) => r.pass).length,
  turns: turns.length,
  passedTurns: turns.filter((t) => !t.issues.length && !t.flags.length).length,
  uniqueMessages,
  flaggedCases: results.filter((r) => r.turns.some((t) => t.flags.length))
    .length,
  modelCalls: turns.reduce((n, t) => n + t.calls, 0),
  modelCases: results.filter((r) => r.turns.some((t) => t.calls > 0)).length,
};
console.log(report);
writeFileSync(
  path + ".json",
  JSON.stringify({ ...report, results }, null, 2) + "\n",
);
