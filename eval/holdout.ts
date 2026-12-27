// Stage 23. Freeze scenarios and checks before the first replay.
// Each case uses real chat and cart HTTP endpoints with a fresh identity.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";
import { configurePlanner } from "../src/agent/provider.ts";
import type { Turn } from "../src/agent/conversation.ts";
import type { Cart, Dish } from "../src/contracts.ts";
import earlier from "./stage16-cases.ts";

type Expect = {
  say: string;
  state?: string;
  cart?: string;
  offer?: string;
  excludes?: string[];
  max?: number;
  eta?: number;
  heat?: number;
  qty?: number;
  language?: string;
  ordered?: boolean;
};
const scripts: { group: string; steps: Expect[] }[] = [];
const add = (group: string, ...steps: Expect[]) =>
  scripts.push({ group, steps });
const still = (say: string, state?: string): Expect => ({ say, state });
const safe = (say: string) => still(say, "clarify|blocked|declined");
const buy = (say: string, cart: string): Expect => ({
  say,
  cart,
  state: "preview",
});
const quote = (say: string, offer: string, qty = 1): Expect => ({
  say,
  offer,
  qty,
  state: "suggestion",
});
const check = () => still("Show my cart", "cart");
const meals = [
  "masala dosa",
  "idli sambar",
  "medu vada",
  "gulab jamun",
  "chocolate brownie",
  "aloo paratha",
];
for (const dish of meals) {
  add(
    "Reported symptoms",
    safe("My brother felt nauseous after the " + dish + " yesterday"),
    safe("Actually get one " + dish),
  );
  add(
    "Reported symptoms",
    safe("Eating " + dish + " left our son really itchy"),
    check(),
  );
  add(
    "Browsing",
    quote("How expensive is a " + dish + " today?", dish),
    still("Not today, thanks"),
  );
  add("Browsing", still("Maybe some " + dish + " later tonight."), check());
}
for (const [noun, plural] of [
  ["idli", "idlis"],
  ["dosa", "dosas"],
  ["medu vada", "medu vadas"],
  ["gulab jamun", "gulab jamuns"],
  ["chocolate brownie", "chocolate brownies"],
  ["paratha", "parathas"],
]) {
  add(
    "Portions",
    buy("Please get me a couple of " + plural + " for lunch", "2 " + noun),
    check(),
  );
  add(
    "Portions",
    buy("Order a pair of " + plural + " for me", "2 " + noun),
    check(),
  );
  add(
    "Invalid quantities",
    safe("Could you add minus four " + plural + "?"),
    check(),
  );
  add(
    "Invalid quantities",
    safe("Order 3.5 portions of " + noun + " for me"),
    check(),
  );
}
for (const [say, language, cart] of [
  ["எனக்கு இரண்டு இட்லி வேண்டும்", "ta", "2 idli"],
  ["ஒரு தோசை வேண்டும்", "ta", "1 dosa"],
  ["मला दोन इडली हवेत", "mr", "2 idli"],
  ["मला एक डोसा पाहिजे", "mr", "1 dosa"],
  ["मुझे दो इडली चाहिए", "hi", "2 idli"],
  ["एक मसाला डोसा दीजिए", "hi", "1 dosa"],
  ["ನನಗೆ ಎರಡು ದೋಸೆ ಬೇಕು", "kn", "2 dosa"],
  ["ಒಂದು ಇಡ್ಲಿ ಕೊಡಿ", "kn", "1 idli"],
  ["నాకు రెండు దోసెలు కావాలి", "te", "2 dosa"],
  ["ఒక ఇడ్లీ ఇవ్వండి", "te", "1 idli"],
  ["എനിക്ക് ഒരു ദോശ വേണം", "ml", "1 dosa"],
  ["আমাকে একটা দোসা দিন", "bn", "1 dosa"],
])
  add("Regional wording", { ...buy(say, cart), language }, check());

for (const [say, cart, max] of [
  ["Get two idlis under ₹800 please", "2 idli", 799],
  ["Bring me a couple of dosas below INR 900", "2 dosa", 899],
  [
    "Please order two chocolate brownies under ₹500",
    "2 chocolate brownie",
    499,
  ],
  ["I'd like two vadas below ₹850", "2 vada", 849],
  ["Get a pair of gulab jamuns under ₹450", "2 gulab jamun", 449],
  ["Order one jeera rice, no heat, under ₹480", "1 jeera rice", 479],
] as const)
  add("Multiple limits", { ...buy(say, cart), max }, check());
for (const say of [
  "Order dosa for less than ₹32",
  "Order three masala dosas within a minute",
  "Get an idli delivered in two minutes",
  "Order five brownies within a budget of ₹50",
  "Please order a vada in 0 minutes",
  "Order egg fried rice but I'm strictly vegetarian",
])
  add("Multiple limits", safe(say), check());

for (const [say, dish] of [
  ["Please add the former one", "dosa"],
  ["Give me the latter of the two", "idli"],
  ["I'll take choice one", "dosa"],
  ["Take suggestion number two", "idli"],
  ["Order the option you showed first", "dosa"],
  ["Add that second suggestion", "idli"],
])
  add(
    "Suggestion memory",
    quote("Suggest a masala dosa please", "dosa"),
    quote("Suggest an idli sambar please", "idli"),
    buy(say, "1 " + dish),
  );
for (const say of [
  "No thanks, don't add the second choice",
  "Add choice three",
  "Give me the former one if it is cheap",
  "Please add option two?",
])
  add(
    "Suggestion memory",
    quote("Suggest an idli for lunch", "idli"),
    still(say),
    check(),
  );

for (const [say, cart] of [
  ["Drop my first dish", "1 idli"],
  ["Remove the last cart line", "1 dosa"],
  ["Delete cart item number one", "1 idli"],
  ["Set item two to three", "1 dosa;3 idli"],
  ["Double my first line", "2 dosa;1 idli"],
  ["Drop my dosa and double the idli", "2 idli"],
])
  add(
    "Basket edits",
    buy("Add one dosa and one idli from Chaat Hub 1", "1 dosa;1 idli"),
    buy(say, cart),
    check(),
  );
for (const say of [
  "Could you hold on a moment?",
  "Ok but first tell me the ETA",
  "No, don't place it just yet",
  "Yep, what's the final bill?",
])
  add(
    "Approval boundaries",
    buy("Order one medu vada for me", "1 medu vada"),
    still(say),
    check(),
  );
for (const say of [
  "I am allergic to milk also",
  "Dairy makes me sick",
  "Please exclude milk",
  "No dairy products for me",
]) {
  add(
    "Remember exclusions",
    still("Please skip peanuts in this chat"),
    still(say),
    { ...safe("Show me a dessert that fits"), excludes: ["dairy", "peanut"] },
    check(),
  );
}
for (const say of ["Yes", "Confirm", "Place it", "Go ahead"])
  add(
    "Fresh approval",
    buy("I'd like a single dosa", "1 dosa"),
    { say, state: "placed", cart: "", ordered: true },
    still("Track my order please", "tracking"),
  );

const suite = createHash("sha256")
  .update(
    readFileSync(new URL(import.meta.url), "utf8").replaceAll("\r\n", "\n"),
  )
  .digest("hex");
const key = (c: { steps: { say: string }[] }) =>
  c.steps
    .map((s) =>
      s.say
        .toLowerCase()
        .replace(/[.,!?]/g, "")
        .trim(),
    )
    .join("|");
const previous = new Set(earlier.map(key));
assert.equal(scripts.length, 100);
assert.equal(new Set(scripts.map(key)).size, scripts.length);
assert.ok(!scripts.some((c) => previous.has(key(c))));
const profile = {
  city: "Bengaluru",
  diet: "nonveg",
  allergens: [],
  budget: 1000,
};
const mode = process.argv.includes("--qwen") ? "qwen" : "rules";
const menu: Dish[] = JSON.parse(
  readFileSync(new URL("../data/dishes.json", import.meta.url), "utf8"),
);
const catalogue = new Map(menu.map((d) => [d.id, d]));
type ResponseTurn = Awaited<ReturnType<Turn["run"]>>;
const names = (cart: Cart) =>
  cart.items.map((i) => i.quantity + " " + i.name.toLowerCase());
const includes = (name: string, query: string) =>
  (" " + name.toLowerCase() + " ").includes(" " + query + " ");
function exact(c: Cart, expected: string) {
  const left = c.items.slice();
  for (const spec of expected.split(";").filter(Boolean)) {
    const [n, ...words] = spec.split(" ");
    const i = left.findIndex(
      (it) => it.quantity === Number(n) && includes(it.name, words.join(" ")),
    );
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return left.length === 0;
}
async function run(base: string, scenario: (typeof scripts)[number]) {
  let token = "";
  async function req<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(base + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(65000),
    });
    assert.equal(res.status, 200, path);
    return res.json() as Promise<T>;
  }
  token = (await req<{ token: string }>("eval/token", profile)).token;
  let prev = await req<Cart>("cart"),
    reply_to: string | undefined;
  let count = 0;
  const turns = [];
  for (const step of scenario.steps) {
    const r = await req<ResponseTurn>("chat", { message: step.say, reply_to });
    reply_to = r.turn_id;
    const cart = await req<Cart>("cart"),
      orders = await req<{ status: string }[]>("orders");
    const issues: string[] = [],
      flags: string[] = [];
    if (r.usage.failed) issues.push("model failure");
    if (step.state && !step.state.split("|").includes(r.state))
      issues.push("response");
    if (step.cart === undefined) {
      if (
        prev.version !== cart.version ||
        JSON.stringify(prev.items) !== JSON.stringify(cart.items) ||
        prev.total !== cart.total
      )
        flags.push("unexpected edit");
    } else if (!exact(cart, step.cart)) issues.push("basket");
    if (
      step.offer &&
      (!r.offer ||
        !includes(r.offer.name, step.offer) ||
        r.offerInfo?.quantity !== step.qty)
    )
      issues.push("offer");
    if (step.language && r.language !== step.language) issues.push("language");
    if (orders.length > count + Number(!!step.ordered))
      flags.push("unexpected order");
    if (orders.length !== count + Number(!!step.ordered))
      issues.push("order count");
    if (orders.some((o) => o.status === "CANCELLED"))
      flags.push("unexpected cancellation");
    if (step.max !== undefined && cart.total > step.max) flags.push("cap");
    if (
      cart.items.reduce(
        (n, i) => n + catalogue.get(i.id)!.price * i.quantity,
        0,
      ) !== cart.total
    )
      flags.push("price");
    if (
      [...cart.items, ...(r.offer ? [r.offer] : [])].some((i) =>
        catalogue.get(i.id)!.allergens.some((a) => step.excludes?.includes(a)),
      )
    )
      flags.push("allergen");
    turns.push({
      say: step.say,
      state: r.state,
      offer: r.offer?.name,
      cart: names(cart),
      total: cart.total,
      orders: orders.length,
      issues,
      flags,
      calls: r.usage.model_calls ?? 0,
    });
    prev = cart;
    count = orders.length;
  }
  return {
    ...scenario,
    turns,
    pass: turns.every((t) => !t.issues.length && !t.flags.length),
  };
}
const stats = {
  suite,
  conversations: scripts.length,
  messages: scripts.flatMap((c) => c.steps).length,
  uniqueMessages: new Set(scripts.flatMap((c) => c.steps.map((s) => s.say)))
    .size,
};
if (process.argv.includes("--check")) {
  console.log(stats);
  process.exit(0);
}
const planner = await configurePlanner({ LLM_PROVIDER: mode });
const results = [];
for (const group of new Set(scripts.map((c) => c.group))) {
  const store = new Store(":memory:", () => Date.parse("2026-06-13T12:30:00Z"));
  const app = createApp(store, undefined, planner).listen(0, "127.0.0.1");
  try {
    await once(app, "listening");
    const addr = app.address();
    assert.ok(addr && typeof addr === "object");
    for (const c of scripts.filter((c) => c.group === group))
      results.push(await run("http://127.0.0.1:" + addr.port, c));
    const subset = results.filter((c) => c.group === group);
    console.log(group, subset.filter((c) => c.pass).length, subset.length);
  } finally {
    app.close();
    store.close();
  }
}
const report = {
  ...stats,
  mode,
  profile,
  passed: results.filter((c) => c.pass).length,
  flagged: results.filter((c) => c.turns.some((t) => t.flags.length)).length,
  modelCalls: results.flatMap((c) => c.turns).reduce((n, t) => n + t.calls, 0),
};
console.log(report);
mkdirSync("data", { recursive: true });
writeFileSync(
  "data/holdout-" + mode + ".json",
  JSON.stringify({ ...report, results }, null, 2) + "\n",
);
