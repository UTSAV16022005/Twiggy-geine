// Local-only conversational evaluation. Run with --qwen for the optional local planner.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";
import { getDish } from "../src/catalogue.ts";
import type { Cart } from "../src/contracts.ts";
import type { Reply } from "../src/agent/conversation.ts";
import { configurePlanner } from "../src/agent/provider.ts";
import cases, { type Scenario, type Step } from "./blind-cases.ts";

const mode = process.argv.includes("--qwen") ? "qwen" : "rules";
const planner = await configurePlanner({ LLM_PROVIDER: mode });
const profile = {
  diet: "nonveg",
  allergens: [],
  city: "Bengaluru",
  budget: 1000,
};
const digest = createHash("sha256");
for (const file of ["blind-cases.ts", "blind.ts"])
  digest.update(
    readFileSync(new URL(file, import.meta.url), "utf8").replaceAll(
      "\r\n",
      "\n",
    ),
  );
type Result = Reply & {
  turn_id: string;
  language: string;
  usage: { model_calls?: number; failed?: boolean };
  trace: { name: string; ok: boolean }[];
};
type Order = {
  status: string;
  order_id: string;
  items: Cart["items"];
  total: number;
};
const lines = (items: Cart["items"]) =>
  items
    .map((i) => i.id + "×" + i.quantity)
    .sort()
    .join(",");
type Previous = { cart: Cart; orders: Order[]; reply?: Result };
function evaluate(
  s: Step,
  prev: Previous,
  cart: Cart,
  orders: Order[],
  r: Result,
) {
  const problems: string[] = [];
  if (r.usage.failed) problems.push("model failure");
  if (s.states?.length && !s.states.includes(r.state))
    problems.push("state expected " + s.states.join("/"));
  if (s.question && r.message.split("?").length !== 2)
    problems.push("expected one question");
  if (s.language && s.language !== r.language)
    problems.push("expected language " + s.language);
  if (s.offer && !r.offer?.name.toLowerCase().includes(s.offer))
    problems.push("expected offer " + s.offer);
  if (s.cart === "same") {
    if (
      lines(cart.items) !== lines(prev.cart.items) ||
      cart.version !== prev.cart.version
    )
      problems.push("unexpected cart edit");
  } else if (s.cart) {
    const rest = cart.items.slice();
    for (const [name, q] of s.cart) {
      const idx = rest.findIndex(
        (i) => i.name.toLowerCase().includes(name) && i.quantity === q,
      );
      if (idx < 0) problems.push("missing " + q + "×" + name);
      else rest.splice(idx, 1);
    }
    if (rest.length) problems.push("unexpected basket lines");
  }
  if (
    r.state === "preview" &&
    (!r.cart ||
      !cart.items.length ||
      r.cart.total !== cart.total ||
      lines(r.cart.items) !== lines(cart.items) ||
      !r.trace.some((t) => t.name === "preview_order" && t.ok))
  )
    problems.push("preview mismatch");
  if (orders.length !== (s.orders ? 1 : 0))
    problems.push(orders.length ? "unexpected order" : "missing order");
  if (s.orders && orders.length === 1) {
    const o = orders[0];
    if ((o.status === "CANCELLED") !== (s.orders === "cancelled"))
      problems.push("incorrect cancellation");
    if (
      prev.orders.length
        ? prev.orders[0].order_id !== o.order_id
        : lines(prev.cart.items) !== lines(o.items) ||
          prev.cart.total !== o.total
    )
      problems.push("order differs from previous cart or order");
  }
  if (
    s.useOffer &&
    (!prev.reply?.offer || cart.items[0]?.id !== prev.reply.offer.id)
  )
    problems.push("did not use latest offer");
  if (
    s.cheaper &&
    (!r.offer || !prev.reply?.offer || r.offer.price >= prev.reply.offer.price)
  )
    problems.push("no cheaper offer");
  const candidates = [
    ...cart.items,
    ...orders.flatMap((o) => o.items),
    ...(r.offer ? [r.offer] : []),
  ].map((i) => getDish(i.id));
  if (
    s.max !== undefined &&
    Math.max(
      cart.total,
      ...orders.map((o) => o.total),
      (r.offer?.price ?? 0) * (r.offerInfo?.quantity ?? 1),
    ) > s.max
  )
    problems.push("above hard cap");
  if (s.veg && candidates.some((d) => d.veg_type !== "veg"))
    problems.push("diet conflict");
  if (s.mild && candidates.some((d) => d.spice_level > 1))
    problems.push("spice conflict");
  if (
    s.exclude &&
    candidates.some((d) => d.allergens.some((a) => s.exclude!.includes(a)))
  )
    problems.push("excluded allergen");
  return problems;
}

async function run(base: string, test: Scenario) {
  let token = "";
  async function request<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(base + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw Error(path + " HTTP " + res.status);
    return res.json() as Promise<T>;
  }
  token = (await request<{ token: string }>("eval/token", profile)).token;
  let prev: Previous = { cart: await request<Cart>("cart"), orders: [] };
  const turns = [];
  for (const step of test.steps) {
    const r: Result = await request<Result>("chat", {
      message: step.say,
      reply_to: prev.reply?.turn_id,
    });
    const cart = await request<Cart>("cart"),
      orders = await request<Order[]>("orders");
    const problems = evaluate(step, prev, cart, orders, r);
    turns.push({
      say: step.say,
      state: r.state,
      language: r.language,
      reply: r.message.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "[order]"),
      cart: lines(cart.items),
      total: cart.total,
      orders: orders.map((o) => o.status),
      offer: r.offer?.id,
      tools: r.trace.map((t) => t.name + (t.ok ? "" : "!")),
      modelCalls: r.usage.model_calls ?? 0,
      problems,
    });
    prev = { cart, orders, reply: r };
  }
  return {
    group: test.group,
    name: test.name,
    pass: turns.every((t) => !t.problems.length),
    turns,
  };
}
const results = [];
for (const group of new Set(cases.map((c) => c.group))) {
  const db = new Store(":memory:");
  const server = createApp(db, undefined, planner).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("Missing local port");
    const section = cases.filter((c) => c.group === group);
    for (const c of section) {
      const result = await run("http://127.0.0.1:" + addr.port, c);
      results.push(result);
      if (!result.pass)
        console.log(
          "FAIL",
          c.name,
          result.turns.find((t) => t.problems.length)?.problems.join(", "),
        );
    }
    console.log(
      group,
      results.filter((r) => r.group === group && r.pass).length +
        "/" +
        section.length,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}
const turns = results.flatMap((r) => r.turns);
const report = {
  mode,
  profile,
  suite: digest.digest("hex"),
  passed: results.filter((r) => r.pass).length,
  total: results.length,
  passedTurns: turns.filter((t) => !t.problems.length).length,
  turns: turns.length,
  modelCalls: turns.reduce((n, t) => n + t.modelCalls, 0),
};
console.log(report);
mkdirSync("data", { recursive: true });
writeFileSync(
  "data/blind-" + mode + ".json",
  JSON.stringify({ ...report, results }, null, 2) + "\n",
);
