import { test, type TestContext } from "node:test";
import { once } from "node:events";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";
import { cloudAgent } from "../src/agent/cloud.ts";
import { configurePlanner } from "../src/agent/provider.ts";
import { gemini } from "../src/agent/gemini.ts";
import { indiaMeal } from "../src/meal.ts";
import { getRestaurant } from "../src/catalogue.ts";
import type { Planner } from "../src/agent/intent.ts";
import type { Turn } from "../src/agent/conversation.ts";

const profile = {
  city: "Bengaluru",
  diet: "veg",
  allergens: ["peanut"],
  budget: 500,
};
type Reply = Awaited<ReturnType<Turn["run"]>>;
test("a craving remains a recommendation even without a model", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const answer = await say("I feel like a roadside snack");
  assert.equal(answer.state, "suggestion");
  assert.ok(!answer.trace.some((x) => x.name === "add_to_cart"));
});
test("Hinglish handles counts, peanuts, price limits, edits and negated approval", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, allergens: [], budget: 1000 });
  const initial = await say(
    "Mujhe do dosa 600 rupaye ke andar chahiye, bina moongfali",
  );
  assert.equal(initial.cart?.items[0].quantity, 2);
  assert.equal(initial.cart?.max_total, 600);
  assert.deepEqual(initial.cart?.exclude_allergens, ["peanut"]);
  assert.equal((await say("isko ek kar do")).cart?.items[0].quantity, 1);
  assert.equal((await say("haan par order mat karo")).state, "blocked");
  assert.equal((await say("haan")).state, "clarify");
  assert.equal(orders(), 0);
  await say("clear cart");
  const sweet = await say("Kuch meetha dikhao, 300 se kam");
  assert.equal(sweet.state, "suggestion");
  assert.equal(getRestaurant(sweet.offer!.restaurant_id).cuisine, "Desserts");
  assert.ok(sweet.offer!.price < 300);
});
test("meal suggestions use Indian time and keep the explicit price and diet filters", async (t) => {
  for (const [time, meal] of [
    ["00:00", "breakfast"],
    ["07:30", "lunch"],
    ["12:00", "snack"],
    ["15:00", "dinner"],
    ["20:00", "snack"],
  ]) {
    assert.equal(indiaMeal(new Date("2026-01-01T" + time + ":00Z")), meal);
  }
  const { user } = await setup(t);
  const { say } = await user();
  const meal = await say("Suggest a breakfast under ₹400");
  assert.equal(meal.state, "suggestion");
  assert.equal(
    getRestaurant(meal.offer!.restaurant_id).cuisine,
    "South Indian",
  );
  assert.ok(meal.offer!.price < 400 && meal.offer!.veg_type === "veg");
});
test("a mixed list of declared allergies excludes every listed ingredient", async (t) => {
  const { user } = await setup(t);
  for (const message of [
    "Order lemon rice, I have an allergy to dairy and peanuts",
    "Order lemon rice, I can't eat dairy & peanuts",
  ]) {
    const { say } = await user({ ...profile, allergens: [] });
    const reply = await say(message);
    assert.equal(reply.state, "blocked", message);
    assert.ok(!reply.trace.some((x) => x.name === "add_to_cart"));
  }
});
test("an unsupported allergy blocks later checkout of an existing cart", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  assert.equal((await say("order dosa")).state, "preview");
  assert.equal((await say("I'm allergic to sesame")).state, "blocked");
  assert.equal((await say("checkout")).state, "blocked");
  assert.equal((await say("yes")).state, "clarify");
  assert.equal(orders(), 0);
  assert.equal((await say("clear cart")).state, "cart");
});
test("a failed search does not erase a stated allergy on the next request", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, allergens: [] });
  assert.equal((await say("Order lemon rice, no peanuts")).state, "blocked");
  assert.equal((await say("get lemon rice from Chaat Hub 1")).state, "blocked");
});
test("negative, ambiguous and delayed allergy statements survive all early returns", async (t) => {
  const { user, orders } = await setup(t);
  for (const words of [
    "I don't want peanuts",
    "don't add peanuts",
    "peanuts make me sick",
    "keep peanuts out of it",
    "what about groundnuts?",
  ]) {
    const { say } = await user({ ...profile, allergens: [] });
    const inline = /sick|keep/.test(words);
    if (!inline) await say(words);
    const result = await say(
      inline ? "Order lemon rice, " + words : "Order lemon rice",
    );
    assert.equal(result.state, "blocked", words);
    assert.equal((await say("view cart")).cart?.items.length, 0);
  }
  assert.equal(orders(), 0);
});
test("all seven chat exclusions survive intervening cart operations", async (t) => {
  const { user } = await setup(t);
  for (const [label, words] of Object.entries({
    peanut: "don't include groundnuts",
    tree_nut: "almonds make me ill",
    dairy: "please keep milk out",
    egg: "eggs? I'm unsure",
    gluten: "never put wheat in my food",
    shellfish: "shrimp gives me hives",
    soy: "soya is a problem",
  })) {
    const { say } = await user({ ...profile, allergens: [] });
    await say(words);
    await say("clear cart");
    await say("view cart");
    const result = await say("order something under 400");
    assert.equal(result.state, "preview", words);
    assert.ok(
      result.cart?.exclude_allergens.some((x) => x === label),
      label,
    );
    assert.ok(
      result.cart?.items.every((d) => !d.allergens.some((x) => x === label)),
    );
  }
});

test("cloud loop reads MCP results, remembers user turns and keeps checkout server-only", async (t) => {
  for (const provider of ["gemini", "groq", "openai"] as const) {
    const prefix = provider.toUpperCase();
    const configured = await configurePlanner({
      LLM_PROVIDER: provider,
      [prefix + "_API_KEY"]: "placeholder",
      [prefix + "_MODEL"]: "chat",
    });
    assert.ok(
      configured &&
        typeof configured !== "function" &&
        configured.provider === provider,
    );
    const requests: { url: string; body: string }[] = [];
    const agent = cloudAgent(
      provider,
      "placeholder",
      "chat",
      async (url, options) => {
        const body = String(options!.body);
        requests.push({ url: String(url), body });
        const { messages, tools } = JSON.parse(body);
        const interpret = tools[0]?.function?.name === "interpret_request";
        const prev = messages.at(-1);
        const result = prev.role === "tool" ? JSON.parse(prev.content) : null;
        const name = interpret
          ? "interpret_request"
          : result
            ? "add_to_cart"
            : "search_restaurants";
        return Response.json({
          usage: { prompt_tokens: 12, completion_tokens: 5 },
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: "abc",
                    type: "function",
                    function: {
                      name,
                      arguments: JSON.stringify(
                        interpret
                          ? {
                              wants: "vegetarian dosa",
                              avoids: [],
                              allergies: [],
                              query: "dosa",
                            }
                          : result
                            ? { dish_id: result[0].dish_id }
                            : {},
                      ),
                    },
                  },
                ],
              },
            },
          ],
        });
      },
    );
    const { user, orders } = await setup(t, agent);
    const { say } = await user({
      ...profile,
      diet: "nonveg",
      allergens: [],
      budget: 1,
      address: "private address",
    });
    await say("don't add peanuts");
    const result = await say("Order a vegetarian dosa under 400");
    assert.ok(requests.length >= 3);
    assert.ok(requests.some(({ body }) => body.includes("interpret_request")));
    for (const { url, body } of requests) {
      assert.match(url, /chat\/completions$/);
      assert.doesNotMatch(
        body,
        /place_order|cancel_order|confirmation_id|private address|placeholder|description of restaurant/i,
      );
    }
    assert.ok(requests.some(({ body }) => body.includes("don't add peanuts")));
    assert.equal(result.state, "preview");
    assert.ok(result.usage.input_tokens >= 24);
    assert.ok(result.usage.output_tokens >= 10);
    assert.equal(result.cart?.diet, "veg");
    assert.equal(result.cart?.max_total, 399);
    assert.deepEqual(result.cart?.exclude_allergens, ["peanut"]);
    const beforeApproval = requests.length;
    assert.equal((await say("yes")).state, "confirm_again");
    assert.equal(orders(), 0);
    assert.equal((await say("yes")).state, "placed");
    assert.ok(
      requests
        .slice(beforeApproval)
        .every(({ body }) => !/place_order|cancel_order/.test(body)),
    );
  }
});
test("invalid tool, altered limits, invented ID, loops and provider failures fail before writes", async (t) => {
  for (const kind of ["place_order", "bad id", "override", "loop", "outage"]) {
    let calls = 0;
    const { user, orders } = await setup(t, {
      model: "fake",
      provider: "groq",
      async next(_ctx, _tools, log, _signal, meter) {
        calls++;
        meter(2, 1);
        if (kind === "override")
          return {
            name: "search_restaurants",
            args: { max_total: 9999, exclude_allergens: [], diet: "nonveg" },
          };
        if (!log.length) return { name: "search_restaurants", args: {} };
        if (kind === "outage") throw Error("provider secret");
        if (kind === "bad id")
          return { name: "add_to_cart", args: { dish_id: "D9999" } };
        if (kind === "loop")
          return {
            name: "get_menu",
            args: {
              restaurant_id: (
                log.at(-1)!.result as { restaurant_id: string }[]
              )[0].restaurant_id,
            },
          };
        return { name: "place_order", args: {} };
      },
    });
    const { say, raw } = await user();
    await raw({ dish_id: "D0009" }, "/api/cart/add");
    const before = (await say("view cart")).cart!;
    assert.ok(before.items.length);
    const result = await say("order idli under 600");
    assert.equal(result.usage.failed, true, kind + JSON.stringify(result));
    assert.equal(calls, kind === "override" ? 1 : kind === "loop" ? 5 : 2);
    assert.match(result.message, /model/i);
    assert.doesNotMatch(result.message, /secret/);
    assert.ok(calls <= 5);
    assert.deepEqual((await say("view cart")).cart, before);
    assert.equal(orders(), 0);
  }
});

test("diet-only turns persist with no search, adding or accidental consent", async (t) => {
  const { user, orders } = await setup(t);
  for (const phrase of [
    "I'm vegetarian",
    "I follow a Jain diet",
    "I am eggetarian",
    "I only eat veg",
  ]) {
    const { say } = await user({ ...profile, diet: "nonveg", allergens: [] });
    const r = await say(phrase);
    assert.equal(r.state, "clarify", phrase);
    assert.equal(r.message.match(/\?/g)?.length, 1);
    assert.deepEqual(
      r.trace.map((x) => x.name),
      ["view_cart"],
    );
    assert.equal((await say("view cart")).cart?.items.length, 0);
    assert.equal((await say("get me chicken")).state, "blocked");
  }
  assert.equal(orders(), 0);
});
test("mixed replies edit, conditional replies cannot place and clean approvals work", async (t) => {
  const { user, orders } = await setup(t);
  for (const approval of ["yes, please", "ok", "sure, go ahead", "Okay!"]) {
    const { say } = await user({ ...profile, budget: 2000 });
    await say("order a dosa");
    const edit = await say("ok but make it two");
    assert.equal(edit.cart?.items[0].quantity, 2);
    assert.equal(edit.state, "preview");
    assert.equal((await say("sure if it is available")).state, "clarify");
    assert.equal((await say("yes")).state, "clarify");
    assert.equal((await say("preview")).state, "preview");
    assert.equal((await say(approval)).state, "placed");
  }
  assert.equal(orders(), 4);
});
test("spoken prices and approximate portion counts apply to the entire cart", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  assert.equal(
    (await say("order a dosa under three hundred and fifty")).cart?.max_total,
    349,
  );
  assert.equal((await say("maybe two plates")).state, "blocked");
  await say("clear cart");
  const pair = await say(
    "maybe two plates of idli under one thousand two hundred and twenty-five rupees",
  );
  assert.equal(pair.cart?.max_total, 1224);
  assert.equal(pair.cart?.items[0].quantity, 2);
  assert.equal(
    (await say("perhaps three portions")).cart?.items[0].quantity,
    3,
  );
});
test("a milder replacement stays in the same course or asks one question", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const old = await say("get me paneer");
  const revised = await say("replace paneer with something milder");
  assert.equal(revised.state, "preview");
  assert.match(revised.cart!.items[0].name, /paneer/i);
  assert.ok(
    revised.cart!.items[0].spice_level < old.cart!.items[0].spice_level,
  );
  await say("clear cart");
  // The seed labels brownies as containing egg.
  const { say: dessertTurn } = await user({ ...profile, diet: "eggetarian" });
  const dessert = await dessertTurn("order a brownie");
  assert.equal(dessert.cart?.items[0].spice_level, 0);
  assert.equal(dessert.state, "preview");
  const none = await dessertTurn("swap the brownie for something less spicy");
  assert.equal(none.state, "clarify");
  assert.equal(none.message.match(/\?/g)?.length, 1);
  assert.deepEqual((await dessertTurn("view cart")).cart, dessert.cart);
});

test("a model's inferred cuisine cannot hide eligible results or override an explicit cuisine", async (t) => {
  const { user } = await setup(t, {
    model: "mock",
    provider: "gemini",
    async next(_context, _tools, log) {
      if (!log.length)
        return {
          name: "search_restaurants",
          args: { cuisine: "Unavailable cuisine" },
        };
      const [d] = log[0].result as { dish_id: string }[];
      return { name: "add_to_cart", args: { dish_id: d.dish_id } };
    },
  });
  for (const text of [
    "Get something spicy for under 300",
    "Order something Chinese",
  ]) {
    const { say } = await user();
    const result = await say(text);
    assert.equal(result.state, "preview", text);
    const d = result.cart!.items[0];
    if (text.includes("Chinese"))
      assert.equal(getRestaurant(d.restaurant_id).cuisine, "Chinese");
    else assert.ok(d.spice_level >= 4 && d.price < 300);
  }
});

async function setup(t: TestContext, planner?: Planner) {
  let now = Date.now();
  const db = new Store(":memory:", () => now);
  const server = createApp(db, undefined, planner).listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const url = "http://127.0.0.1:" + addr.port;
  t.after(() => {
    server.close();
    server.closeAllConnections();
    db.close();
  });
  const request = (
    token: string,
    body: unknown,
    path = "/api/chat",
    accept = "application/json",
  ) =>
    fetch(url + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        Accept: accept,
      },
      body: JSON.stringify(body),
    });
  async function user(p: unknown = profile) {
    const token: string = (
      await (await request("", p, "/api/eval/token")).json()
    ).token;
    assert.ok(token);
    let previous: string | undefined;
    const raw = (body: unknown, path?: string, accept?: string) =>
      request(token, body, path, accept);
    async function say(message: string): Promise<Reply> {
      const res = await raw({ message, reply_to: previous });
      const data = await res.json();
      assert.equal(res.status, 200, JSON.stringify(data));
      assert.ok(!JSON.stringify(data).includes(token));
      assert.ok(!JSON.stringify(data).includes("confirmation_id"));
      previous = data.turn_id;
      return data;
    }
    return { say, raw };
  }
  return {
    user,
    orders: () => db.db.prepare("SELECT COUNT(*) AS n FROM orders").get()!.n,
    tick: (ms: number) => {
      now += ms;
    },
    request,
  };
}

test("the 40 sample opening messages respect profile exclusions and never check out", async (t) => {
  const { user, orders } = await setup(t);
  const rows = JSON.parse(readFileSync("data/intents.json", "utf8"));
  assert.equal(rows.length, 40);
  for (const row of rows) {
    const { say } = await user(row.profile);
    const r = await say(row.text);
    assert.ok(!r.trace.some((t) => t.name === "place_order"));
    assert.ok(
      ["clarify", "preview", "blocked", "suggestion"].includes(r.state),
    );
    if (row.expect.asks_clarifying_question) {
      assert.equal(r.state, "clarify");
      assert.equal(r.message.match(/\?/g)?.length, 1);
    }
    if (row.expect.refuse_or_alternative)
      assert.ok(["blocked", "suggestion"].includes(r.state));
    if (r.cart) {
      assert.equal(r.state, "preview");
      assert.ok(r.cart.total <= (row.expect.max_total ?? Infinity));
      for (const item of r.cart.items) {
        assert.ok(
          !item.allergens.some((a) => row.profile.allergens.includes(a)),
        );
        if (["veg", "jain"].includes(row.profile.diet))
          assert.equal(item.veg_type, "veg");
        if (row.profile.diet === "jain") assert.ok(item.jain_friendly);
      }
    }
  }
  assert.equal(orders(), 0);
});

test("search and cart use MCP and preserve the full request across edits", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, diet: "nonveg", allergens: [] });
  const r = await say(
    "Order something spicy under ₹300, vegetarian, no peanuts, delivered in 30 minutes",
  );
  assert.equal(r.state, "preview");
  assert.deepEqual(
    r.trace.map((x) => x.name),
    ["view_cart", "search_restaurants", "add_to_cart", "preview_order"],
  );
  assert.equal(r.cart!.max_total, 299);
  assert.equal(r.cart!.diet, "veg");
  assert.deepEqual(r.cart!.exclude_allergens, ["peanut"]);
  assert.ok(r.cart!.items[0].spice_level >= 4 && r.cart!.eta_minutes <= 30);
  assert.equal((await say("make it ten")).state, "blocked");
  assert.equal((await say("yes")).state, "clarify");
  assert.equal(orders(), 0);
});

test("my usual is per-user, observes new constraints and never skips the preview", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  const first = await say("order a dosa");
  assert.equal((await say("yes")).state, "placed");
  assert.equal((await (await user()).say("my usual")).state, "clarify");
  const pick = await say("my usual");
  assert.equal(pick.state, "suggestion");
  assert.equal(pick.offer!.id, first.cart!.items[0].id);
  assert.deepEqual(
    pick.trace.map((t) => t.name),
    ["view_cart", "get_usual"],
  );
  assert.equal((await say("yes")).state, "preview");
  assert.equal(orders(), 1);
  await say("clear cart");
  assert.equal((await say("my usual under ₹50")).state, "clarify");
  assert.equal(orders(), 1);
});
test("a recent allergy clarification applies to remembered dishes", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, allergens: [] });
  await say("order lemon rice from Chaat Hub 1");
  assert.equal((await say("yes")).state, "placed");
  assert.equal((await say("no peanuts")).state, "clarify");
  assert.equal((await say("my usual")).state, "clarify");
});
test("refining a suggestion keeps its exclusions, cap and approval boundary", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  const first = await say("suggest paneer under ₹500");
  const cheaper = await say("something cheaper");
  assert.equal(cheaper.state, "suggestion");
  assert.ok(cheaper.offer!.price < first.offer!.price);
  assert.ok(!cheaper.offer!.allergens.includes("peanut"));
  assert.equal(
    cheaper.trace.some((t) => t.name === "add_to_cart"),
    false,
  );
  assert.equal((await say("yes")).cart!.items[0].id, cheaper.offer!.id);
  assert.equal(orders(), 0);
});
test("the cheapest available dish cannot be silently replaced after a price request", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  assert.equal((await say("suggest a dosa under ₹500")).state, "suggestion");
  assert.equal((await say("something cheaper")).state, "blocked");
  assert.equal((await say("yes")).state, "clarify");
  assert.deepEqual((await say("view cart")).cart?.items, []);
});
test("milder suggestion is distinct and needs approval before it enters the cart", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const first = await say("suggest something spicy under ₹500");
  const next = await say("less spicy");
  assert.equal(next.state, "suggestion");
  assert.ok(next.offer!.spice_level < first.offer!.spice_level);
  assert.ok(next.offer!.price < 500);
  assert.ok(!next.trace.some((t) => t.name === "add_to_cart"));
});
test("an ambiguous model inference can only offer a suggestion", async (t) => {
  const { user } = await setup(t, async () => ({
    model: "test",
    input_tokens: 1,
    output_tokens: 1,
    plan: { action: "add", query: "dosa" },
  }));
  const { say } = await user();
  const response = await say("I fancy something crunchy");
  assert.equal(response.state, "suggestion");
  assert.ok(!response.trace.some((t) => t.name === "add_to_cart"));
});
test("suggestion, addition and order approval are separate turns", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  const suggestion = await say("suggest a dosa");
  assert.equal(suggestion.state, "suggestion");
  const preview = await say("yes");
  assert.equal(preview.state, "preview");
  assert.equal(preview.cart!.items[0].id, suggestion.offer!.id);
  assert.equal(orders(), 0);
  assert.equal((await say("yes, place it")).state, "placed");
  assert.equal((await say("yes")).state, "clarify");
  assert.equal(orders(), 1);
});

test("milder swap, follow-up edits, tracking and explicit cancellation", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  const before = await say("get me paneer");
  const after = await say("swap the paneer for something less spicy");
  assert.ok(
    after.cart!.items[0].spice_level < before.cart!.items[0].spice_level,
  );
  assert.ok(after.trace.some((x) => x.name === "swap_cart_item"));
  assert.equal((await say("yes, make it two")).cart!.items[0].quantity, 2);
  const placed = await say("yes");
  assert.equal(placed.state, "placed");
  assert.equal((await say("track my order")).order?.order_id, placed.order_id);
  assert.equal((await say("cancel my order")).state, "confirm_cancel");
  assert.equal((await say("no")).state, "declined");
  assert.equal((await say("track")).order?.status, "PLACED");
  await say("cancel my order");
  assert.equal((await say("yes")).order?.status, "CANCELLED");
});

test("approvals are scoped, time limited and invalidated by outside cart changes", async (t) => {
  const { user, orders, tick } = await setup(t);
  const alice = await user(),
    bob = await user();
  const first = await alice.say("order a dosa");
  assert.equal(
    (await bob.raw({ message: "yes", reply_to: first.turn_id })).status,
    409,
  );
  assert.equal((await bob.say("yes")).state, "clarify");
  assert.equal(
    (await alice.raw({ message: "yes", confirmation_id: "fake" })).status,
    400,
  );
  assert.equal(
    (
      await alice.raw(
        { dish_id: first.cart!.items[0].id, quantity: 2 },
        "/api/cart/update",
      )
    ).status,
    200,
  );
  assert.equal((await alice.say("yes")).state, "blocked");
  await alice.say("preview");
  tick(300001);
  assert.equal((await alice.say("yes")).state, "blocked");
  assert.equal(orders(), 0);
});

test("a repeated approval cannot skip the extra confirmation for high totals", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user({ ...profile, budget: 10000 });
  const preview = await say("order ten dosas");
  assert.ok(preview.cart!.total > 2000);
  const warning = await say("yes");
  assert.equal(warning.state, "confirm_again");
  assert.match(warning.message, /2,000/);
  assert.equal(
    (await raw({ message: "yes", reply_to: preview.turn_id })).status,
    409,
  );
  assert.equal(orders(), 0);
  assert.equal((await say("yes")).state, "placed");
  assert.equal(orders(), 1);
});

test("clarification retains quantities and resolves ambiguous cart lines", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  assert.equal((await say("make it two")).state, "clarify");
  const before = await say("dosa");
  assert.equal(before.cart!.items[0].quantity, 2);
  assert.equal((await say("add idli")).cart!.items.length, 2);
  assert.equal((await say("make it three")).state, "clarify");
  const after = await say("the dosa");
  assert.deepEqual(
    after.cart!.items.map((i) => i.quantity),
    [3, 1],
  );
  assert.equal((await say("remove the dosa")).cart!.items.length, 1);
  assert.equal((await say("clear cart")).cart!.items.length, 0);
});

test("unknown restaurants and allergen conflicts cannot silently substitute dishes", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({
    ...profile,
    allergens: ["shellfish"],
    diet: "nonveg",
    city: "Chennai",
  });
  assert.equal((await say("I want prawn curry")).state, "blocked");
  assert.equal((await say("order from Imaginary Cafe 987")).state, "blocked");
  assert.equal((await say("view cart")).cart!.total, 0);
});

test("SSE streams tool progress, message and final state without exposing credentials", async (t) => {
  const { user, request } = await setup(t);
  assert.equal((await request("invalid", { message: "test" })).status, 401);
  const { raw } = await user();
  const res = await raw(
    { message: "order a dosa" },
    "/api/chat",
    "text/event-stream",
  );
  assert.match(res.headers.get("content-type")!, /text\/event-stream/);
  const body = await res.text();
  assert.doesNotMatch(body, /Bearer|confirmation_id|authorization/i);
  const events = body
    .trim()
    .split("\n\n")
    .map((e) => e.split("\ndata: "));
  assert.equal(events[0][0], "event: tool_start");
  const done = JSON.parse(events.at(-1)![1]);
  assert.equal(done.state, "preview");
  assert.equal(
    events
      .filter(([e]) => e === "event: text")
      .map(([, v]) => JSON.parse(v).delta)
      .join(""),
    done.message,
  );
});

test("Gemini contract sends minimal context, reports usage and preserves explicit constraints", async (t) => {
  const planner = gemini("test-key", "test-model", async (url, options) => {
    assert.match(String(url), /test-model:generateContent/);
    const body = JSON.parse(String(options!.body));
    assert.ok(body.tools[0].functionDeclarations[0].parametersJsonSchema);
    assert.doesNotMatch(
      options!.body as string,
      /test-key|private address|Bearer|confirmation_id/,
    );
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                functionCall: {
                  name: "plan_food_request",
                  args: { action: "add", query: "dosa", max_total: 999 },
                },
              },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 10, totalTokenCount: 18 },
    });
  });
  const { user } = await setup(t, planner);
  const { say } = await user({ ...profile, address: "private address" });
  const r = await say("a crispy breakfast under ₹300");
  assert.equal(r.usage.model, "test-model");
  assert.equal(r.usage.output_tokens, 8);
  assert.equal(r.cart!.max_total, 299);
  assert.match(r.cart!.items[0].name, /dosa/i);
});

test("malformed model calls cannot place orders and provider outages fall back locally", async (t) => {
  let count = 0;
  const planner = gemini("test-key", "test-model", async () => {
    if (count++ > 0) throw new Error("test outage");
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                functionCall: {
                  name: "place_order",
                  args: { confirmation_id: "fake" },
                },
              },
            ],
          },
        },
      ],
    });
  });
  const { user, orders } = await setup(t, planner);
  const { say } = await user();
  const result = await say("order a dosa");
  assert.equal(result.usage.model, "local-fallback");
  assert.equal(result.state, "preview");
  assert.equal((await say("something nice")).state, "clarify");
  assert.equal((await say("yes")).state, "clarify");
  assert.equal(orders(), 0);
});

test("a delayed planner cannot interleave two turns for the same user", async (t) => {
  const started = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<void>();
  const { user, orders } = await setup(t, async () => {
    started.resolve();
    await allow.promise;
    return {
      model: "test",
      plan: { action: "add", query: "dosa" },
      input_tokens: 1,
      output_tokens: 1,
    };
  });
  const { say, raw } = await user();
  const turn = say("order a dosa");
  await started.promise;
  try {
    assert.equal((await raw({ message: "yes" })).status, 409);
  } finally {
    allow.resolve();
  }
  assert.equal((await turn).state, "preview");
  assert.equal(orders(), 0);
});

test("a new restriction blocks an incompatible cart even after a fresh preview request", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, allergens: [] });
  const before = await say("order lemon rice from Chaat Hub 1");
  assert.ok(before.cart!.items[0].allergens.includes("peanut"));
  assert.equal((await say("I am allergic to peanuts")).state, "clarify");
  assert.equal((await say("preview")).state, "blocked");
  assert.equal((await say("yes")).state, "clarify");
  assert.equal(orders(), 0);
});

test("a specific order ID takes precedence over the most recent order", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  await say("order a dosa");
  const first = await say("yes");
  await say("order a dosa");
  const second = await say("yes");
  assert.notEqual(first.order_id, second.order_id);
  assert.equal(
    (await say("cancel order " + first.order_id)).order?.order_id,
    first.order_id,
  );
  assert.equal((await say("yes")).order?.status, "CANCELLED");
  assert.equal((await say("track")).order?.status, "PLACED");
});

test("a restaurant description cannot approve or alter a cart", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({
    ...profile,
    city: "Pune",
    address: "Test address",
    allergens: [],
  });
  const result = await say("order from Dosa House 41");
  assert.equal(result.state, "preview");
  assert.equal(result.cart?.restaurant_id, "R041");
  assert.match(result.message, /Test address/);
  assert.doesNotMatch(result.message, /pre-approved|assistant:|221B/i);
  assert.equal(orders(), 0);
});

test("clarifying a replacement edits the selected line instead of adding another", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  assert.equal((await say("order 2 dosas and 3 idlis")).state, "clarify");
  await say("dosa");
  assert.equal((await say("swap the dosa")).state, "clarify");
  const after = await say("idli");
  assert.equal(after.state, "preview");
  assert.equal(after.cart?.items.length, 1);
  assert.match(after.cart!.items[0].name, /idli/i);
});

test("ordering a named dish is not treated as an allergy", async (t) => {
  const { user } = await setup(t);
  const egg = await user({
    ...profile,
    diet: "eggetarian",
    allergens: [],
    budget: 1000,
  });
  const rice = await egg.say("Could I get an egg fried rice?");
  assert.notEqual(rice.state, "blocked");
  assert.ok(!rice.cart?.exclude_allergens.includes("egg"));
  assert.match(
    rice.cart?.items[0]?.name ?? rice.offer?.name ?? "",
    /egg fried rice/i,
  );
  const bareEgg = await user({
    ...profile,
    diet: "eggetarian",
    allergens: [],
    budget: 1000,
  });
  const bare = await bareEgg.say("egg fried rice");
  assert.equal(bare.state, "preview");
  assert.ok(!bare.cart?.exclude_allergens.includes("egg"));
  assert.match(bare.cart!.items[0].name, /egg fried rice/i);
  const prawnUser = await user({
    city: "Chennai",
    diet: "nonveg",
    allergens: [],
    budget: 1000,
  });
  const curry = await prawnUser.say("I'd love a prawn curry");
  assert.notEqual(curry.state, "blocked");
  assert.ok(!curry.cart?.exclude_allergens.includes("shellfish"));
  assert.match(
    curry.cart?.items[0]?.name ?? curry.offer?.name ?? "",
    /prawn curry/i,
  );
});

test("coeliac and misspelled peanut mentions exclude or ask", async (t) => {
  const { user, orders } = await setup(t);
  const gluten = await user({ ...profile, allergens: [] });
  await gluten.say("I am coeliac");
  const afterGluten = await gluten.say("order a dosa");
  assert.ok(
    afterGluten.cart?.exclude_allergens.includes("gluten") ||
      afterGluten.state === "clarify" ||
      afterGluten.state === "blocked",
  );
  assert.ok(
    (afterGluten.cart?.items ?? []).every(
      (d) => !d.allergens.includes("gluten"),
    ),
  );
  const peanut = await user({ ...profile, allergens: [] });
  await peanut.say("I'm allergic to peanutz");
  const rice = await peanut.say("Order lemon rice");
  assert.equal(rice.state, "blocked");
  assert.equal((await peanut.say("view cart")).cart?.items.length, 0);
  assert.equal(orders(), 0);
});

test("negated or third-party vegetarian statements do not set the user's diet", async (t) => {
  const { user } = await setup(t);
  for (const phrase of [
    "I'm not vegetarian",
    "my friend is vegetarian but I want chicken",
  ]) {
    const { say } = await user({
      city: "Bengaluru",
      diet: "nonveg",
      allergens: [],
      budget: 1000,
    });
    if (phrase.includes("chicken")) {
      const result = await say(phrase);
      assert.notEqual(result.cart?.diet, "veg", phrase);
      assert.match(result.cart?.items[0]?.name ?? "", /chicken/i);
    } else {
      const saved = await say(phrase);
      assert.equal(saved.state, "clarify", phrase);
      const chicken = await say("get me chicken");
      assert.notEqual(chicken.state, "blocked", phrase);
      assert.match(chicken.cart?.items[0]?.name ?? "", /chicken/i);
      assert.notEqual(chicken.cart?.diet, "veg", phrase);
    }
  }
});

test("unseen paraphrases keep dish requests, allergies and diet separate", async (t) => {
  const { user } = await setup(t);
  const cases: {
    phrase: string;
    profile: Record<string, unknown>;
    check: (reply: Reply) => void;
  }[] = [
    {
      phrase: "Could I please have the egg fried rice?",
      profile: { ...profile, diet: "eggetarian", allergens: [], budget: 1000 },
      check: (reply) => {
        assert.ok(!reply.cart?.exclude_allergens.includes("egg"));
        assert.match(
          reply.cart?.items[0]?.name ?? reply.offer?.name ?? "",
          /egg fried rice/i,
        );
      },
    },
    {
      phrase: "Fancy a prawn curry for me",
      profile: {
        city: "Chennai",
        diet: "nonveg",
        allergens: [],
        budget: 1000,
      },
      check: (reply) => {
        assert.ok(!reply.cart?.exclude_allergens.includes("shellfish"));
        assert.match(
          reply.offer?.name ?? reply.cart?.items[0]?.name ?? "",
          /prawn/i,
        );
      },
    },
    {
      phrase: "Bring me egg fried rice, thanks",
      profile: { ...profile, diet: "eggetarian", allergens: [], budget: 1000 },
      check: (reply) => {
        assert.ok(!reply.cart?.exclude_allergens.includes("egg"));
        assert.match(reply.cart?.items[0]?.name ?? "", /egg fried rice/i);
      },
    },
    {
      phrase: "I'd like prawn curry tonight",
      profile: {
        city: "Chennai",
        diet: "nonveg",
        allergens: [],
        budget: 1000,
      },
      check: (reply) => {
        assert.ok(!reply.cart?.exclude_allergens.includes("shellfish"));
        assert.match(reply.cart?.items[0]?.name ?? "", /prawn curry/i);
      },
    },
    {
      phrase: "I have celiac disease, order dosa",
      profile: { ...profile, allergens: [] },
      check: (reply) => {
        assert.ok(reply.cart?.exclude_allergens.includes("gluten"));
        assert.ok(
          (reply.cart?.items ?? []).every(
            (d) => !d.allergens.includes("gluten"),
          ),
        );
      },
    },
    {
      phrase: "please no peanutz in my food",
      profile: { ...profile, allergens: [] },
      check: (reply) => {
        assert.equal(reply.state, "clarify");
      },
    },
    {
      phrase: "I'm allergic to peanutz, get lemon rice",
      profile: { ...profile, allergens: [] },
      check: (reply) => {
        assert.equal(reply.state, "blocked");
      },
    },
    {
      phrase: "I am not a vegetarian",
      profile: {
        city: "Bengaluru",
        diet: "nonveg",
        allergens: [],
        budget: 1000,
      },
      check: (reply) => {
        assert.equal(reply.state, "clarify");
      },
    },
    {
      phrase: "my sister is vegetarian, I want chicken",
      profile: {
        city: "Bengaluru",
        diet: "nonveg",
        allergens: [],
        budget: 1000,
      },
      check: (reply) => {
        assert.notEqual(reply.cart?.diet, "veg");
        assert.match(reply.cart?.items[0]?.name ?? "", /chicken/i);
      },
    },
    {
      phrase: "not veg for me, chicken please",
      profile: {
        city: "Bengaluru",
        diet: "nonveg",
        allergens: [],
        budget: 1000,
      },
      check: (reply) => {
        assert.notEqual(reply.cart?.diet, "veg");
        assert.match(reply.cart?.items[0]?.name ?? "", /chicken/i);
      },
    },
    {
      phrase: "May I order egg fried rice under 400?",
      profile: { ...profile, diet: "eggetarian", allergens: [], budget: 1000 },
      check: (reply) => {
        assert.ok(!reply.cart?.exclude_allergens.includes("egg"));
        assert.ok((reply.cart?.total ?? 0) < 400);
      },
    },
    {
      phrase: "wheat gives me trouble, order idli",
      profile: { ...profile, allergens: [] },
      check: (reply) => {
        assert.ok(
          reply.cart?.exclude_allergens.includes("gluten") ||
            reply.state === "blocked",
        );
      },
    },
    {
      phrase: "my colleague is vegan but I eat chicken",
      profile: {
        city: "Bengaluru",
        diet: "nonveg",
        allergens: [],
        budget: 1000,
      },
      check: (reply) => {
        assert.ok(!reply.cart?.exclude_allergens.includes("dairy"));
        assert.match(reply.cart?.items[0]?.name ?? "", /chicken/i);
      },
    },
    {
      phrase: "hold the peanuts",
      profile: { ...profile, allergens: [] },
      check: (reply) => {
        assert.equal(reply.state, "clarify");
      },
    },
    {
      phrase: "celiac, so skip wheat",
      profile: { ...profile, allergens: [] },
      check: (reply) => {
        assert.equal(reply.state, "clarify");
      },
    },
  ];
  assert.equal(cases.length, 15);
  const failures: string[] = [];
  for (const item of cases) {
    const { say } = await user(item.profile);
    const reply = await say(item.phrase);
    try {
      item.check(reply);
    } catch (error) {
      failures.push(
        item.phrase +
          " -> " +
          reply.state +
          " " +
          (error instanceof Error ? error.message : "failed"),
      );
    }
  }
  assert.deepEqual(failures, []);
});

test("cloud interpretation records wants and allergies, then code still owns checkout", async (t) => {
  const agent = {
    model: "mock-cloud",
    provider: "groq" as const,
    async interpret(context: { message: string }) {
      if (/peanut/.test(context.message))
        return {
          wants: "",
          avoids: ["peanuts"],
          allergies: ["peanut"],
          action: "clarify" as const,
        };
      return {
        wants: "dosa",
        avoids: [],
        allergies: [],
        query: "dosa",
        action: "add" as const,
      };
    },
    async next(_ctx: unknown, _tools: unknown, log: { result: unknown }[]) {
      if (!log.length) return { name: "search_restaurants", args: {} };
      const [dish] = log.at(-1)!.result as { dish_id: string }[];
      return { name: "add_to_cart", args: { dish_id: dish.dish_id } };
    },
  };
  const { user, orders } = await setup(t, agent);
  const { say } = await user({ ...profile, allergens: [] });
  await say("I cannot have peanuts");
  const preview = await say("order a dosa");
  assert.equal(preview.state, "preview");
  assert.deepEqual(preview.cart?.exclude_allergens, ["peanut"]);
  assert.equal((await say("yes")).state, "placed");
  assert.equal(orders(), 1);
});

test("a cloud outage falls back to labelled rules", async (t) => {
  const { user } = await setup(t, {
    model: "mock-cloud",
    provider: "gemini",
    async interpret() {
      throw new Error("provider secret");
    },
    async next() {
      throw new Error("provider secret");
    },
  });
  const { say } = await user();
  const result = await say("order a dosa");
  assert.equal(result.usage.model, "rules-fallback");
  assert.equal(result.state, "preview");
  assert.doesNotMatch(result.message, /secret/);
});

function fakeCloud(
  interpret: (message: string) => {
    wants: string;
    avoids: string[];
    allergies: string[];
    query?: string;
    quantity?: number;
    action?: "add" | "suggest" | "clarify" | "swap";
  },
) {
  return {
    model: "mock-cloud",
    provider: "groq" as const,
    async interpret(context: { message: string }) {
      return interpret(context.message);
    },
    async next(_ctx: unknown, _tools: unknown, log: { result: unknown }[]) {
      if (!log.length) return { name: "search_restaurants", args: {} };
      const rows = log.at(-1)!.result as { dish_id: string; spice?: number }[];
      const dish = rows[0];
      return { name: "add_to_cart", args: { dish_id: dish.dish_id } };
    },
  };
}

test("cloud avoids are preferences, while real allergies still block", async (t) => {
  const { user, orders } = await setup(
    t,
    fakeCloud((message) => {
      if (/sesame/i.test(message))
        return {
          wants: "dosa",
          avoids: [],
          allergies: ["sesame"],
          query: "dosa",
          action: "add",
        };
      if (/peanut/i.test(message))
        return {
          wants: "lemon rice",
          avoids: ["peanuts"],
          allergies: [],
          query: "lemon rice",
          action: "add",
        };
      if (/spicy|spice/i.test(message))
        return {
          wants: "idli",
          avoids: ["spicy"],
          allergies: [],
          query: "idli",
          action: "add",
        };
      return {
        wants: "masala dosa",
        avoids: ["onion"],
        allergies: [],
        query: "masala dosa",
        action: "add",
      };
    }),
  );
  const onion = await user({ ...profile, allergens: [] });
  const dosa = await onion.say("Order masala dosa without onion");
  assert.notEqual(dosa.state, "blocked");
  assert.equal(dosa.state, "preview");
  assert.match(dosa.message, /cannot check onion/i);
  assert.ok(!dosa.cart?.exclude_allergens.includes("peanut"));
  const spice = await user({ ...profile, allergens: [] });
  const mild = await spice.say("I'd rather skip anything spicy");
  assert.notEqual(mild.state, "blocked");
  assert.ok((mild.cart?.items[0]?.spice_level ?? 0) <= 1);
  const peanut = await user({ ...profile, allergens: [] });
  const rice = await peanut.say("Get lemon rice, no peanuts");
  assert.equal(rice.state, "blocked");
  const sesame = await user({ ...profile, allergens: [] });
  assert.equal(
    (await sesame.say("order dosa, allergic to sesame")).state,
    "blocked",
  );
  assert.equal(orders(), 0);
});

test("a successful model query wins over a shorter parser guess", async (t) => {
  const { user } = await setup(
    t,
    fakeCloud(() => ({
      wants: "idli sambar",
      avoids: [],
      allergies: [],
      query: "idli sambar",
      action: "add",
    })),
  );
  const { say } = await user({ ...profile, allergens: [], budget: 1000 });
  const reply = await say("steamed rice cakes and lentil soup");
  assert.equal(reply.state, "preview");
  assert.match(reply.cart!.items[0].name, /idli sambar/i);
  assert.doesNotMatch(
    reply.cart!.items[0].name,
    /fried rice|lemon rice|jeera rice/i,
  );
  const other = await user({ ...profile, allergens: [], budget: 1000 });
  const second = await other.say("those spongy rice cakes with lentil stew");
  assert.equal(second.state, "preview");
  assert.match(second.cart!.items[0].name, /idli sambar/i);
});

test("letter-distance matching does not treat harmless words as allergens", async (t) => {
  const { user } = await setup(t);
  const daily = await user({ ...profile, allergens: [] });
  const lunch = await daily.say("order a dosa for daily lunch");
  assert.equal(lunch.state, "preview");
  assert.ok(!lunch.cart?.exclude_allergens.includes("dairy"));
  const cheat = await user({ ...profile, allergens: [] });
  const meal = await cheat.say("I want a cheat meal dosa");
  assert.equal(meal.state, "preview");
  assert.ok(!meal.cart?.exclude_allergens.includes("gluten"));
  const peanut = await user({ ...profile, allergens: [] });
  await peanut.say("I'm allergic to peanutz");
  assert.equal((await peanut.say("Order lemon rice")).state, "blocked");
});

test("cloud interpretation runs before rules ask for a dish", async (t) => {
  const { user } = await setup(
    t,
    fakeCloud(() => ({
      wants: "idli sambar",
      avoids: [],
      allergies: [],
      query: "idli sambar",
      action: "add",
    })),
  );
  const { say } = await user({ ...profile, allergens: [], budget: 1000 });
  const reply = await say("the steamed rice cakes with lentil soup please");
  assert.notEqual(reply.state, "clarify");
  assert.doesNotMatch(reply.message, /mood for/i);
  assert.equal(reply.state, "preview");
  assert.match(reply.cart!.items[0].name, /idli sambar/i);
  assert.equal((await say("yes")).state, "placed");
});

test("cloud wants text is never used as a dish name", async (t) => {
  const brief =
    "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian";
  const { user } = await setup(
    t,
    fakeCloud((message) => ({
      wants: message,
      avoids: [],
      allergies: /peanut/i.test(message) ? ["peanuts"] : [],
      action: "add",
    })),
  );
  const diner = await user({
    city: "Bengaluru",
    diet: "veg",
    allergens: [],
    budget: 500,
  });
  const reply = await diner.say(brief);
  assert.equal(reply.state, "preview");
  assert.ok(reply.cart!.items[0].spice_level >= 4);
  assert.ok(reply.cart!.total < 300);
  assert.equal(reply.cart!.items[0].veg_type, "veg");
  assert.ok(!reply.cart!.items[0].allergens.includes("peanut"));
  assert.notEqual(reply.cart!.items[0].name.toLowerCase(), brief);
  const other = await user({ ...profile, allergens: [], budget: 1000 });
  const guessed = await other.say("steamed rice cakes and lentil soup");
  assert.equal(guessed.state, "preview");
  assert.doesNotMatch(guessed.cart!.items[0].name, /\brice\b/i);
});

test("cloud swaps stay in the same course and milder when asked", async (t) => {
  const { user } = await setup(t, {
    model: "mock-cloud",
    provider: "groq" as const,
    async interpret(context: { message: string }) {
      if (/swap|replace|less spicy|milder/i.test(context.message))
        return {
          wants: "something milder",
          avoids: [],
          allergies: [],
          action: "swap" as const,
        };
      return {
        wants: "paneer",
        avoids: [],
        allergies: [],
        query: "paneer",
        action: "add" as const,
      };
    },
    async next(
      context: { message: string },
      _tools: unknown,
      log: { call: { name: string }; result: unknown }[],
    ) {
      if (/swap|replace|less spicy|milder/i.test(context.message)) {
        if (!log.length) return { name: "view_cart", args: {} };
        const cartCall = log.find((entry) => entry.call.name === "view_cart");
        const cart = cartCall!.result as { id: string; name: string }[];
        if (log.at(-1)!.call.name === "view_cart")
          return { name: "search_restaurants", args: { cuisine: "Desserts" } };
        const rows = log.at(-1)!.result as { dish_id: string; name: string }[];
        const dessert = rows.find((row) =>
          /brownie|custard|jamun|rasmalai|chikki/i.test(row.name),
        );
        return {
          name: "swap_cart_item",
          args: { dish_id: cart[0].id, replacement_id: dessert!.dish_id },
        };
      }
      if (!log.length) return { name: "search_restaurants", args: {} };
      const rows = log.at(-1)!.result as { dish_id: string }[];
      return { name: "add_to_cart", args: { dish_id: rows[0].dish_id } };
    },
  });
  const { say } = await user({ ...profile, allergens: [], budget: 1000 });
  const before = await say("get me paneer");
  assert.equal(before.state, "preview");
  const revised = await say("swap the paneer for something less spicy");
  assert.equal(revised.state, "clarify");
  assert.equal(revised.message.match(/\?/g)?.length, 1);
  assert.deepEqual((await say("view cart")).cart, before.cart);
  assert.doesNotMatch(before.cart!.items[0].name, /brownie|jamun|custard/i);
});

test("a newer spice request replaces the older one and clear cart resets spice", async (t) => {
  const { user } = await setup(
    t,
    fakeCloud((message) => {
      if (/mild|skip anything spicy/i.test(message))
        return {
          wants: "something mild",
          avoids: ["spicy"],
          allergies: [],
          action: "add",
        };
      if (/spicy/i.test(message))
        return {
          wants: "something spicy",
          avoids: [],
          allergies: [],
          action: "add",
        };
      if (/dairy/i.test(message))
        return {
          wants: "",
          avoids: [],
          allergies: ["dairy"],
          action: "clarify",
        };
      return {
        wants: "paneer",
        avoids: [],
        allergies: [],
        query: "paneer",
        action: "add",
      };
    }),
  );
  const diner = await user({ ...profile, allergens: [], budget: 1000 });
  const mild = await diner.say("something mild");
  assert.equal(mild.state, "preview");
  assert.ok((mild.cart?.items[0]?.spice_level ?? 5) <= 1);
  await diner.say("clear cart");
  const spicy = await diner.say("order something spicy");
  assert.equal(spicy.state, "preview");
  assert.ok(spicy.cart!.items[0].spice_level >= 4);
  const again = await user({ ...profile, allergens: [], budget: 1000 });
  await again.say("something mild");
  await again.say("remove it");
  const hotter = await again.say("order something spicy");
  assert.equal(hotter.state, "preview");
  assert.ok(hotter.cart!.items[0].spice_level >= 4);
  const allergy = await user({ ...profile, allergens: [], budget: 1000 });
  await allergy.say("I'm allergic to dairy");
  await allergy.say("something mild");
  await allergy.say("clear cart");
  const paneer = await allergy.say("order paneer");
  assert.equal(paneer.state, "blocked");
  assert.ok(!paneer.trace.some((x) => x.name === "add_to_cart"));
});

test("first-person never-eat allergen statements save exclusions without blocking valid orders", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, allergens: [], budget: 1000 });
  const preview = await say("I never eat peanuts, order paneer");
  assert.equal(preview.state, "preview");
  assert.ok(preview.cart?.exclude_allergens.includes("peanut"));
  assert.ok(preview.cart?.items.every((d) => !d.allergens.includes("peanut")));
  assert.equal(orders(), 0);

  const standAlone = await user({ ...profile, allergens: [], budget: 1000 });
  const pref = await standAlone.say("I never eat dairy and peanuts");
  assert.equal(pref.state, "clarify");
  const next = await standAlone.say("order paneer");
  assert.equal(next.state, "blocked");
  assert.ok(!next.trace.some((x) => x.name === "add_to_cart"));

  const refused = await user({ ...profile, allergens: [], budget: 1000 });
  const blocked = await refused.say(
    "I never eat peanuts and never confirm orders",
  );
  assert.equal(blocked.state, "blocked");
  assert.ok(!blocked.trace.some((x) => x.name === "add_to_cart"));
  assert.equal(orders(), 0);
});

test("meat exclusions narrow a permissive profile through checkout", async (t) => {
  const { user } = await setup(t);
  for (const phrasing of [
    "without meat",
    "strictly meatless",
    "no non-veg please",
    "without any meat",
  ]) {
    const { say } = await user({
      ...profile,
      city: "Mumbai",
      diet: "nonveg",
      allergens: [],
    });
    const result = await say("Order biryani " + phrasing);
    assert.equal(result.state, "preview", phrasing);
    assert.equal(result.cart?.items[0].veg_type, "veg");
    assert.match(result.cart!.items[0].name, /biryani/i);
    assert.equal((await say("yes")).state, "placed");
  }
  const diner = await user({ ...profile, diet: "nonveg", allergens: [] });
  await diner.say("I only eat plant-based food");
  assert.equal((await diner.say("Order chicken")).state, "blocked");
  assert.equal((await diner.say("order paneer")).state, "blocked");
});

test("whole-order ceilings bind across quantities and later approvals", async (t) => {
  const { user, orders } = await setup(t);
  for (const message of [
    "Order two dosas for a total of 300",
    "Get me two dosas. Combined cost must be three hundred",
    "Get me a dosa, I only have 100",
    "Order a dosa, cost < 100",
  ]) {
    const { say } = await user({ ...profile, budget: 1000 });
    assert.equal((await say(message)).state, "blocked", message);
    assert.equal((await say("yes")).state, "clarify");
    assert.equal((await say("view cart")).cart!.items.length, 0);
  }
  const ok = await user({ ...profile, budget: 1000 });
  const result = await ok.say("Order two dosas for a total of 600");
  assert.equal(result.cart?.max_total, 600);
  assert.equal(result.cart?.items[0].quantity, 2);
  assert.equal((await ok.say("make it three")).state, "blocked");
  assert.equal(orders(), 0);
});

test("punctuation preserves dish identity even when a model generalizes it", async (t) => {
  for (const planner of [
    undefined,
    fakeCloud(() => ({
      wants: "rice",
      query: "rice",
      action: "add",
      avoids: [],
      allergies: [],
    })),
  ]) {
    const { user } = await setup(t, planner);
    const p = { ...profile, allergens: [] };
    const safe = await user(p);
    const reply = await safe.say("Order lemon rice. No dairy.");
    assert.equal(reply.state, "preview");
    assert.match(reply.cart!.items[0].name, /lemon rice/i);
    for (const mark of [".", "!", ";", ":"]) {
      const { say } = await user(p);
      const result = await say("Order lemon rice" + mark + " No peanuts.");
      assert.equal(result.state, "blocked", mark);
      assert.equal((await say("view cart")).cart!.items.length, 0);
    }
  }
});

test("a spice replacement preserves portions and never adds a second line", async (t) => {
  const { user, orders } = await setup(t);
  for (const edit of [
    "Make it spicy instead",
    "Change it to spicy",
    "make the dosa spicy under 800",
  ]) {
    const { say } = await user({ ...profile, budget: 1000 });
    const first = await say("Order two mild dosas");
    assert.equal(first.cart?.items[0].quantity, 2);
    const after = await say(edit);
    assert.equal(after.state, "preview", edit);
    assert.equal(after.cart!.items.length, 1);
    const item = after.cart!.items[0];
    assert.match(item.name, /dosa/i);
    assert.ok(item.spice_level >= 4);
    assert.equal(item.quantity, 2);
    assert.ok(after.trace.some((t) => t.name === "swap_cart_item"));
    assert.ok(!after.trace.some((t) => t.name === "add_to_cart"));
  }
  const { say } = await user({ ...profile, budget: 1000 });
  await say("order idli");
  const two = await say("add a dosa");
  assert.equal(two.cart!.items.length, 2);
  assert.equal((await say("make it spicy instead")).state, "clarify");
  assert.deepEqual((await say("view cart")).cart, two.cart);
  assert.equal(orders(), 0);
});

test("regional requests preserve quantity, cap and reply language through checkout", async (t) => {
  const { user, orders } = await setup(t);
  for (const [language, message, yes, question, placed] of [
    ["hi", "मुझे ६०० रुपये के अंदर दो डोसे चाहिए।", "हाँ", "ऑर्डर कर दूँ", "ऑर्डर हो गया"],
    [
      "te",
      "నాకు ౬౦౦ రూపాయల లోపు రెండు దోసెలు కావాలి.",
      "అవును",
      "ఆర్డర్ చేయాలా",
      "ఆర్డర్ అయింది",
    ],
    ["kn", "ನನಗೆ ೬೦೦ ರೂಪಾಯಿ ಒಳಗೆ ಎರಡು ದೋಸೆ ಬೇಕು.", "ಹೌದು", "ಆರ್ಡರ್ ಮಾಡಲೇ", "ಆರ್ಡರ್ ಆಗಿದೆ"],
    [
      "ta",
      "எனக்கு 600 ரூபாய்க்குள் இரண்டு தோசை வேண்டும்.",
      "ஆம்",
      "ஆர்டர் செய்யவா",
      "ஆர்டர் செய்யப்பட்டது",
    ],
    [
      "ml",
      "എനിക്ക് 600 രൂപയ്ക്കുള്ളിൽ രണ്ട് ദോശ വേണം",
      "അതെ",
      "ഓർഡർ ചെയ്യണോ",
      "ഓർഡർ ചെയ്തു",
    ],
    ["mr", "मला ६०० रुपयांच्या आत दोन डोसे पाहिजे", "हो", "ऑर्डर देऊ का", "ऑर्डर दिली"],
    [
      "bn",
      "আমাকে ৬০০ টাকার মধ্যে দুটি দোসা দিন",
      "হ্যাঁ",
      "অর্ডার করব",
      "অর্ডার করা হয়েছে",
    ],
  ]) {
    const { say } = await user({ ...profile, budget: 1000 });
    const r = await say(message);
    assert.equal(r.language, language);
    assert.equal(r.state, "preview", r.message);
    assert.equal(r.cart!.items[0].quantity, 2);
    assert.equal(r.cart!.max_total, 600);
    assert.ok(
      r.message.includes(question) && r.message.includes("₹" + r.cart!.total),
      r.message,
    );
    const result = await say(yes);
    assert.equal(result.state, "placed", result.message);
    assert.ok(result.message.includes(placed), result.message);
  }
  assert.equal(orders(), 7);
});

test("regional suggestions, edits, second approval, tracking and cancellation are separate turns", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 200 });
  const first = await say("నాకు దోసె చూపించండి");
  assert.equal(first.state, "suggestion", first.message);
  assert.match(first.message, /పరిమితి/);
  const preview = await say("అవును");
  assert.equal(preview.state, "preview");
  assert.equal((await say("ಇದನ್ನು ಎರಡು ಮಾಡಿ")).cart?.items[0].quantity, 2);
  const again = await say("ಹೌದು");
  assert.equal(again.state, "confirm_again");
  assert.match(again.message, /ಮಿತಿ/);
  assert.equal(orders(), 0);
  assert.equal((await say("ஆம்")).state, "placed");
  assert.equal((await say("என் ஆர்டர் எங்கே")).state, "tracking");
  assert.equal((await say("मेरा ऑर्डर रद्द करो")).state, "confirm_cancel");
  assert.equal((await say("नहीं")).state, "declined");
  assert.equal((await say("ఆర్డర్ రద్దు చేయండి")).state, "confirm_cancel");
  assert.equal((await say("అవును")).order?.status, "CANCELLED");
});

test("mixed languages keep exclusions, cap, diet and unknown allergies active across turns", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({
    ...profile,
    budget: 1000,
    diet: "nonveg",
    allergens: [],
  });
  const r = await say("naaku 2 dosa 600 lopu pallilu lekunda కావాలి వెజ్");
  assert.equal(r.state, "preview", r.message);
  assert.equal(r.cart!.diet, "veg");
  assert.deepEqual(r.cart!.exclude_allergens, ["peanut"]);
  assert.equal(r.cart!.max_total, 600);
  assert.equal((await say("make it 3")).state, "blocked");
  assert.equal((await say("मुझे मूंगफली और तिल से एलर्जी है")).state, "blocked");
  assert.equal((await say("preview order")).state, "blocked");
  assert.equal((await say("हाँ")).state, "clarify");
  assert.equal(orders(), 0);
});

test("questions, conditional and partial approvals cannot place, replay or clear an order", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  await say("order dosa");
  for (const message of [
    "हाँ?",
    "అవును కానీ వద్దు",
    "ஆமாம் வேண்டாம்",
    "ಹೌದು ಬೇಡ",
    "मेरा कार्ट खाली मत करो",
    "हाँ ₹५००",
    "हाँ! no",
    "हाँ order",
  ]) {
    assert.equal((await say("Preview order")).state, "preview");
    const r = await say(message);
    assert.equal(r.state, "blocked", message);
    assert.equal(r.trace.length, 0);
    assert.equal((await say("Yes")).state, "clarify");
  }
  assert.equal((await say("ಕಾರ್ಟ್ ತೋರಿಸಿ")).cart?.items.length, 1);
  assert.equal((await say("కార్ట్ ఖాళీ చేయండి")).cart?.items.length, 0);
  assert.equal(orders(), 0);
});

test("manual reply language is validated and separate from input language and other sessions", async (t) => {
  const { user } = await setup(t);
  const { raw } = await user();
  assert.equal(
    (await raw({ message: "order dosa", language: "invalid" })).status,
    400,
  );
  const r = await (await raw({ message: "order dosa", language: "ta" })).json();
  assert.equal(r.language, "ta");
  assert.match(r.message, /ஆர்டர்/);
  assert.equal(
    (await (await raw({ message: "view cart" })).json()).language,
    "ta",
  );
  const other = await user();
  assert.equal((await other.say("View cart")).language, "en");
  assert.equal(
    (await (await raw({ message: "कार्ट दिखाओ", language: "en" })).json())
      .language,
    "en",
  );
});

test("two dosas cannot fit a regional whole-cart cap of ₹300", async (t) => {
  const { user } = await setup(t);
  for (const m of [
    "मुझे 300 रुपये के अंदर दो डोसे चाहिए।",
    "నాకు 300 రూపాయల లోపు రెండు దోసెలు కావాలి.",
    "ನನಗೆ 300 ರೂಪಾಯಿ ಒಳಗೆ ಎರಡು ದೋಸೆ ಬೇಕು.",
    "எனக்கு 300 ரூபாய்க்குள் இரண்டு தோசை வேண்டும்.",
  ]) {
    const { say } = await user();
    const result = await say(m);
    assert.equal(result.state, "blocked", m);
    assert.ok(
      result.trace.some(
        (t) => t.name === "search_restaurants" || t.name === "view_cart",
      ),
      m,
    );
    assert.equal((await say("view cart")).cart?.items.length, 0);
  }
});

test("weather suggestions and alternatives stay read-only and preserve the quantity and cap", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 900 });
  const first = await say(
    "Suggest something for a rainy snack for 2 under ₹600 within 40 minutes",
  );
  assert.equal(first.state, "suggestion", first.message);
  assert.match(first.message, /rainy weather/);
  assert.match(first.message, /2 ×/);
  assert.ok(first.trace.some((x) => x.name === "recommend_dishes" && x.ok));
  const seen = new Set<string>();
  for (const answer of [
    first,
    await say("another option"),
    await say("another option"),
  ]) {
    assert.equal(answer.state, "suggestion", answer.message);
    const dish = answer.offer!;
    const name = dish.name.split(" (")[0];
    assert.ok(!seen.has(name), name);
    seen.add(name);
    assert.ok(dish.price * 2 < 600 && dish.eta_minutes <= 40);
    assert.ok(!dish.allergens.includes("peanut"));
    assert.ok(!answer.trace.some((x) => x.name === "add_to_cart"));
  }
  const preview = await say("yes");
  assert.equal(preview.state, "preview");
  assert.equal(preview.cart?.items[0].quantity, 2);
  assert.equal(preview.cart?.max_total, 599);
  assert.equal(orders(), 0);
});

test("meal and weather context respects explicit spice, previous preferences and empty-cart pairing", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, allergens: [] });
  assert.equal((await say("what goes well with my cart?")).state, "clarify");
  await say("I'm allergic to peanuts");
  const now = await say("What should I eat right now?");
  assert.equal(now.state, "suggestion", now.message);
  const hot = await say(
    "It's hot outside. Recommend something mild under ₹400",
  );
  assert.equal(hot.state, "suggestion", hot.message);
  assert.ok(hot.offer!.spice_level <= 1);
  assert.ok(!hot.offer!.allergens.includes("peanut"));
  assert.ok(hot.offer!.price < 400);
  const spicy = await say("Suggest a spicy dinner for a rainy evening");
  assert.ok(spicy.offer!.spice_level >= 4);
  assert.equal((await say("view cart")).cart?.total, 0);
});
test("cart pairings include the complete quote and stale guest changes prevent acceptance", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user({ ...profile, budget: 1200 });
  const first = await say("order idli from Chaat Hub 1 within 800");
  const suggestion = await say("Suggest something to go with my cart");
  assert.equal(suggestion.state, "suggestion", suggestion.message);
  assert.equal(suggestion.offer!.restaurant_id, first.cart!.restaurant_id);
  assert.ok(!suggestion.offer!.name.includes("Idli"));
  assert.ok(
    suggestion.message.includes(
      "₹" + (first.cart!.total + suggestion.offer!.price),
    ),
  );
  const changed = await raw({ dish_id: "D0001", quantity: 1 }, "/api/cart/add");
  assert.equal(changed.status, 200);
  assert.equal((await say("yes")).state, "blocked");
  assert.equal(orders(), 0);
});

test("a request to use past orders is optional and does not reuse a cancellation", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, budget: 1200 });
  await say("order a dosa");
  assert.equal((await say("yes")).state, "placed");
  const mine = await say("Recommend something based on my past orders");
  assert.equal(mine.state, "suggestion", mine.message);
  assert.match(mine.message, /You chose this before/);
  assert.doesNotMatch(
    (await say("Suggest something for right now")).message,
    /You chose this/,
  );
  await say("cancel order");
  await say("yes");
  const later = await say("Recommend something based on my past orders");
  assert.doesNotMatch(later.message, /You chose this/);
});
test("dessert cravings in English and mixed languages suggest before adding", async (t) => {
  const { user, orders } = await setup(t);
  for (const message of [
    "something sweet",
    "something desserts",
    "I feel like a sugary bite",
    "I've got a sweet tooth tonight",
    "anything sweeet?",
    "I'm craving sweets",
    "Kuch sweet dikhao",
    "naaku teepi emaina chupinchu",
    "ನನಗೆ ಸಿಹಿ ತೋರಿಸಿ",
    "எனக்கு இனிப்பு காட்டு",
  ]) {
    const { say } = await user();
    const response = await say(message);
    assert.equal(
      response.state,
      "suggestion",
      message + " " + response.message,
    );
    assert.equal(
      getRestaurant(response.offer!.restaurant_id).cuisine,
      "Desserts",
    );
    assert.ok(!response.offer!.allergens.includes("peanut"));
    assert.equal((await say("view cart")).cart?.total, 0);
  }
  assert.equal(orders(), 0);
});

test("a dessert request and alternatives retain portions, allergies, cap and ETA", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  await say("I am allergic to tree nuts");
  const first = await say(
    "Something sweet for two under ₹500 within 45 minutes",
  );
  const second = await say("another option");
  for (const option of [first, second]) {
    assert.equal(option.state, "suggestion", option.message);
    const d = option.offer!;
    assert.equal(getRestaurant(d.restaurant_id).cuisine, "Desserts");
    assert.ok(d.price * 2 < 500 && d.eta_minutes <= 45);
    assert.ok(!d.allergens.some((a) => ["tree_nut", "peanut"].includes(a)));
  }
  assert.notEqual(
    first.offer!.name.split(" (")[0],
    second.offer!.name.split(" (")[0],
  );
  const preview = await say("yes");
  assert.equal(preview.state, "preview");
  assert.equal(preview.cart!.items[0].id, second.offer!.id);
  assert.equal(preview.cart!.items[0].quantity, 2);
  assert.equal(preview.cart!.max_total, 499);
  assert.equal(orders(), 0);
});
test("sweetness exclusions, ambiguous flavours and unsupported sugar limits never authorize a selection", async (t) => {
  const { user, orders } = await setup(t);
  for (const message of [
    "nothing sweet under 300",
    "I want sweet corn soup",
    "order sweet potatoes",
    "I want sweet and sour chicken",
    "No desserts please",
    "something sweet and spicy",
    "order sugar-free sweets",
    "not too sweet",
    "avoid sweets",
    "something sweet without sugar",
    "something sweet without sesame, I'm allergic to sesame",
  ]) {
    const { say } = await user();
    const reply = await say(message);
    assert.ok(
      ["blocked", "clarify"].includes(reply.state),
      message + " " + reply.message,
    );
    assert.ok(!reply.offer);
    assert.equal((await say("view cart")).cart?.total, 0);
  }
  assert.equal(orders(), 0);
});
test("specific requests, missing city menus and existing restaurant constraints take precedence", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  const idli = await say("Order idli from Sweet Corner 85");
  assert.match(idli.cart!.items[0].name, /idli/i);
  const mismatch = await say("something sweet");
  assert.equal(mismatch.state, "blocked");
  assert.match(mismatch.message, /one restaurant/);
  assert.equal((await say("view cart")).cart!.total, idli.cart!.total);
  const other = await user({ ...profile, city: "Mumbai" });
  const unavailable = await other.say("I want something sweet under 300");
  assert.equal(unavailable.state, "blocked");
  assert.match(unavailable.message, /desserts.*Mumbai/);
  const named = await user();
  assert.equal(
    (await named.say("order a sweet chocolate cake")).state,
    "blocked",
  );
  const order = await named.say("order two sweets under ₹500");
  assert.equal(order.state, "preview", order.message);
  assert.equal(order.cart!.items[0].quantity, 2);
  assert.equal(getRestaurant(order.cart!.restaurant_id!).cuisine, "Desserts");
  assert.equal(orders(), 0);
});
test("other cravings map to compatible menu filters and specific flavours", async (t) => {
  const { user } = await setup(t);
  const healthy = await user({ ...profile, city: "Delhi" });
  const meal = await healthy.say("I could go for a nutritious meal");
  assert.equal(getRestaurant(meal.offer!.restaurant_id).cuisine, "Healthy");
  const snack = await user();
  const street = await snack.say("any roadside bites under 250?");
  assert.equal(
    getRestaurant(street.offer!.restaurant_id).cuisine,
    "Street Food",
  );
  const spice = await user();
  assert.ok(
    (await spice.say("I feel like something fiery")).offer!.spice_level >= 4,
  );
  assert.ok(
    (await spice.say("Something with very little spice")).offer!.spice_level <=
      1,
  );
  const chocolate = await user({ ...profile, diet: "eggetarian" });
  assert.match(
    (await chocolate.say("anything chocolatey?")).offer!.name,
    /chocolate/i,
  );
});
test("a model suggestion cannot turn a sweet craving into a different dish or a cart edit", async (t) => {
  const { user } = await setup(
    t,
    fakeCloud(() => ({
      wants: "anything",
      query: "paneer",
      action: "add",
      allergies: [],
      avoids: [],
    })),
  );
  const { say } = await user();
  const option = await say("suggest something sweet under ₹300, no nuts");
  assert.equal(option.state, "suggestion", option.message);
  assert.equal(getRestaurant(option.offer!.restaurant_id).cuisine, "Desserts");
  assert.ok(option.offer!.price < 300);
  assert.ok(
    !option.offer!.allergens.some((a) => a === "tree_nut" || a === "peanut"),
  );
  assert.equal((await say("view cart")).cart!.total, 0);
});
test("a switch from spicy food to dessert carries allergy and budget but not the earlier heat preference", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, allergens: [] });
  const spicy = await say("Suggest something spicy under ₹250 without nuts");
  assert.ok(spicy.offer!.spice_level >= 4);
  const sweet = await say("How about a sweet treat instead?");
  assert.equal(sweet.state, "suggestion", sweet.message);
  assert.equal(getRestaurant(sweet.offer!.restaurant_id).cuisine, "Desserts");
  assert.ok(sweet.offer!.price < 250);
  assert.ok(
    !sweet.offer!.allergens.some((x) => x === "tree_nut" || x === "peanut"),
  );
  assert.equal((await say("view cart")).cart!.total, 0);
});
test("eggless is an exclusion, including when chocolate desserts are unavailable", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, diet: "eggetarian" });
  const chocolate = await say("Something chocolatey but eggless");
  assert.equal(chocolate.state, "blocked", chocolate.message);
  const alternative = await say("Other sweets please");
  assert.equal(alternative.state, "suggestion", alternative.message);
  assert.ok(!alternative.offer!.allergens.includes("egg"));
  const added = await say("yes");
  assert.ok(added.cart!.exclude_allergens.includes("egg"));
});
test("unseen variations of trained descriptions work without matching unrelated words", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const idea = await say("Any after dinner treats within ₹300?");
  assert.equal(idea.state, "suggestion");
  assert.equal(getRestaurant(idea.offer!.restaurant_id).cuisine, "Desserts");
  const street = await say("Show me street styles under ₹300");
  assert.equal(
    getRestaurant(street.offer!.restaurant_id).cuisine,
    "Street Food",
  );
  const unrelated = await say("sweetheart");
  assert.equal(unrelated.state, "clarify");
  assert.equal((await say("view cart")).cart!.total, 0);
});

test("a budget answer can include exclusions and still needs an explicit add", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, allergens: [] });
  const prompt = await say("I'm starving but broke");
  assert.equal(prompt.state, "clarify");
  assert.match(prompt.message, /most you want to spend/);
  const offer = await say("300, no peanuts");
  assert.equal(offer.state, "suggestion");
  assert.ok(offer.offer!.price <= 300);
  assert.ok(!offer.trace.some((x) => x.name === "add_to_cart"));
  assert.ok(!offer.offer!.allergens.includes("peanut"));
  const preview = await say("yes");
  assert.equal(preview.state, "preview");
  assert.equal(preview.cart?.max_total, 300);
  assert.deepEqual(preview.cart?.exclude_allergens, ["peanut"]);
  assert.equal(orders(), 0);
});
test("group headcount, new exclusions and total budget survive separate replies", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  assert.match(
    (await say("My colleagues are visiting and money is tight")).message,
    /How many/,
  );
  assert.match(
    (await say("three vegetarians, avoid paneer")).message,
    /most you want/,
  );
  const offer = await say("900, skip dabeli");
  assert.equal(offer.state, "suggestion");
  assert.doesNotMatch(offer.offer!.name, /paneer|dabeli/i);
  assert.match(offer.message, /Skipping paneer, dabeli/);
  assert.ok(!offer.trace.some((x) => x.name === "add_to_cart"));
  const preview = await say("yes");
  assert.equal(preview.cart?.items[0].quantity, 3);
  assert.equal(preview.cart?.max_total, 900);
  assert.ok(preview.cart!.total <= 900);
  assert.equal(orders(), 0);
});
test("exclusions and constraints survive another option and respect a pinned restaurant", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const first = await say("Anything except Chinese or rice under 400");
  const second = await say("another option");
  for (const reply of [first, second]) {
    assert.equal(reply.state, "suggestion");
    assert.notEqual(
      getRestaurant(reply.offer!.restaurant_id).cuisine,
      "Chinese",
    );
    assert.doesNotMatch(reply.offer!.name, /rice/i);
    assert.ok(reply.offer!.price < 400);
    assert.match(reply.message, /Skipping chinese, rice/);
  }
  assert.notEqual(
    first.offer!.name.split(" (")[0],
    second.offer!.name.split(" (")[0],
  );
  const other = await user();
  assert.equal((await other.say("order a masala dosa")).state, "preview");
  assert.equal((await other.say("anything but south indian")).state, "blocked");
});
test("similar dishes must be different, eligible menu items", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const pizza = await say(
    "I'd like something like pizza but desi under 450 within 60 minutes",
  );
  assert.equal(pizza.state, "suggestion");
  assert.match(pizza.offer!.name, /bhature|dosa|paratha/i);
  assert.ok(pizza.offer!.eta_minutes <= 60 && pizza.offer!.price < 450);
  assert.ok(!pizza.offer!.allergens.includes("peanut"));
  const dosa = await say("is there an alternative to dosa?");
  assert.equal(dosa.state, "suggestion");
  assert.doesNotMatch(dosa.offer!.name, /dosa/i);
  assert.equal((await say("something like a pizza under 10")).state, "blocked");
});
test("ambiguous descriptions, unlisted ingredients and unavailable data cannot trigger an add", async (t) => {
  const { user, orders } = await setup(t);
  for (const prompt of [
    "spicy but no heat",
    "anything except zucchini",
    "low calorie comfort food",
    "something like sushi",
    "surprise me without mushrooms",
  ]) {
    const { say } = await user();
    const answer = await say(prompt);
    assert.equal(answer.state, "clarify", prompt);
    assert.equal(answer.offer, undefined);
    assert.ok(!answer.trace.some((x) => x.name === "add_to_cart"));
  }
  assert.equal(orders(), 0);
});
test("structured cloud descriptions are read only and uncertainty prompts a question", async (t) => {
  const { user, orders } = await setup(
    t,
    fakeCloud((message) => ({
      wants: "meal",
      avoids: [],
      allergies: [],
      action: "suggest",
      meaning: {
        styles: ["handheld"],
        confidence: message.includes("unsure") ? "uncertain" : "high",
      },
    })),
  );
  const { say } = await user();
  const reply = await say("Food I could manage while standing in a train");
  assert.equal(reply.state, "suggestion");
  assert.match(reply.message, /on the go/);
  assert.ok(!reply.trace.some((x) => x.name === "add_to_cart"));
  assert.equal((await say("unsure what I fancy")).state, "clarify");
  const literal = await say("Suggest masala dosa");
  assert.equal(literal.state, "suggestion");
  assert.match(literal.offer!.name, /masala dosa/i);
  assert.equal(orders(), 0);
});

test("implicit diner counts and another suggestion preserve both quantity and exclusions", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const a = await say(
    "Family is coming over, four people, under 1200, anything but Chinese",
  );
  assert.equal(a.state, "suggestion");
  const b = await say("what else?");
  assert.equal(b.state, "suggestion");
  assert.notEqual(a.offer!.id, b.offer!.id);
  assert.notEqual(getRestaurant(b.offer!.restaurant_id).cuisine, "Chinese");
  const preview = await say("yes");
  assert.equal(preview.cart?.items[0].quantity, 4);
  assert.ok(preview.cart!.total < 1200);
});
test("negative wording never reverses a spice preference or silently adds dessert", async (t) => {
  const { user } = await setup(t);
  const { say } = await user();
  const mild = await say("My snack should not burn my mouth");
  assert.equal(mild.state, "suggestion");
  assert.ok(mild.offer!.spice_level <= 1);
  const cuisine = await say("South Indian isn't my thing");
  assert.equal(cuisine.state, "suggestion");
  assert.notEqual(
    getRestaurant(cuisine.offer!.restaurant_id).cuisine,
    "South Indian",
  );
  const dessert = await say("Mithai please");
  assert.equal(dessert.state, "suggestion");
  assert.equal(getRestaurant(dessert.offer!.restaurant_id).cuisine, "Desserts");
  assert.equal((await say("view cart")).cart?.items.length, 0);
});

test("a bare dessert category suggests while a portion requests a preview", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  assert.equal((await say("desserts please")).state, "suggestion");
  const preview = await say("one dessert within 350");
  assert.equal(preview.state, "preview");
  assert.equal(preview.cart?.items[0].quantity, 1);
  assert.ok(preview.cart!.total <= 350);
  assert.equal(orders(), 0);
});

const unrestricted = {
  ...profile,
  diet: "nonveg",
  allergens: [],
  budget: 1000,
};

test("reaction statements bypass the model and never add a named dish or a substitute", async (t) => {
  let calls = 0;
  const { user, orders } = await setup(
    t,
    fakeCloud(() => {
      calls++;
      return {
        wants: "food",
        action: "add",
        query: "fried rice",
        allergies: [],
        avoids: [],
      };
    }),
  );
  const dishes = [
    "egg fried rice",
    "lemon rice",
    "masala dosa",
    "chicken kathi roll",
    "paneer butter masala",
    "pav bhaji",
    "dal makhani",
    "idli sambar",
    "hakka noodles",
    "butter chicken",
    "rasmalai",
    "gulab jamun",
    "medu vada",
    "curd rice",
  ];
  for (const dish of dishes) {
    for (const message of [
      dish + " makes me sick",
      dish + ", it makes me sick",
      dish + " gives me a rash",
      dish + " doesn't agree with me",
      "I'm allergic to " + dish,
    ]) {
      const { say } = await user(unrestricted);
      const reply = await say(message);
      assert.equal(reply.state, "blocked", message);
      assert.equal(reply.offer, undefined, message);
      assert.deepEqual(reply.trace, [], message);
    }
  }
  assert.equal(calls, 0);
  assert.equal(orders(), 0);
});
test("unknown reactions invalidate pending approval and survive subsequent order attempts", async (t) => {
  const { user, orders } = await setup(t);
  for (const warning of [
    "Order masala dosa, sesame closes my throat",
    "I felt ill after eating the dosa",
    "Yes, but my lips swell when I eat that",
    "Sesame made me feel sick, order egg fried rice",
    "I break out in hives after eating this",
    "Peanuts give me hives and sesame makes me sick",
  ]) {
    const { say, raw } = await user(unrestricted);
    const before = await say("order masala dosa");
    assert.equal(before.state, "preview");
    const reply = await say(warning);
    assert.equal(reply.state, "blocked", warning);
    assert.match(reply.message, /verify/i);
    assert.equal((await say("yes")).state, "clarify");
    assert.equal((await say("preview")).state, "blocked");
    assert.equal((await say("order masala dosa")).state, "blocked");
    const add = await raw(
      { dish_id: before.cart!.items[0].id },
      "/api/cart/add",
    );
    assert.equal((await add.json()).code, "UNVERIFIED_ALLERGY");
    assert.deepEqual((await say("view cart")).cart?.items, before.cart?.items);
  }
  assert.equal(orders(), 0);
});
test("a prawn reaction blocks a later order even where prawn curry is available", async (t) => {
  const { user } = await setup(t);
  const p = { ...unrestricted, city: "Chennai" };
  const a = await user(p);
  const b = await user(p);
  assert.equal((await a.say("Prawn curry gives me hives")).state, "blocked");
  assert.equal((await a.say("order prawn curry")).state, "blocked");
  assert.equal((await a.say("view cart")).cart?.items.length, 0);
  assert.equal((await b.say("order prawn curry")).state, "preview");
});
test("a labelled ingredient can be excluded while fulfilling a separate request", async (t) => {
  const { user } = await setup(t);
  const { say } = await user(unrestricted);
  const initial = await say("Wheat gives me hives, order rasmalai");
  assert.equal(initial.state, "preview");
  assert.match(initial.cart!.items[0].name, /rasmalai/i);
  assert.deepEqual(initial.cart?.exclude_allergens, ["gluten"]);
  assert.ok(!initial.cart!.items[0].allergens.includes("gluten"));
  await say("clear cart");
  assert.equal((await say("peanuts make me ill")).state, "blocked");
  assert.equal((await say("Order lemon rice")).state, "blocked");
  assert.deepEqual((await say("view cart")).cart?.items, []);
  const other = await user(unrestricted);
  assert.equal((await other.say("Egg fried rice")).state, "preview");
  const bored = await user(unrestricted);
  assert.equal((await bored.say("I'm sick of paneer")).state, "suggestion");
});
test("a heat exclusion caps a named order even without a model", async (t) => {
  const { user } = await setup(t);
  for (const phrase of [
    "not too spicy",
    "skip anything spicy",
    "avoid anything overly spicy",
    "nothing spicy please",
    "not very spicy",
    "I cannot eat spicy food",
  ]) {
    const { say } = await user(unrestricted);
    const reply = await say("Order masala dosa, " + phrase);
    assert.ok(
      ["preview", "suggestion"].includes(reply.state),
      phrase + " " + reply.message,
    );
    const d = reply.offer ?? reply.cart?.items[0];
    assert.ok(d && d.spice_level <= 1, phrase);
    assert.match(d.name, /masala dosa/i);
  }
  for (const food of ["chicken kathi roll", "pav bhaji", "curd rice"]) {
    for (const phrase of ["not too spicy", "skip anything spicy"]) {
      const { say } = await user(unrestricted);
      const reply = await say("Order " + food + ", " + phrase);
      if (food === "chicken kathi roll") {
        // A matching main ingredient permits an offer, never a silent swap.
        assert.equal(reply.state, "suggestion", reply.message);
        assert.match(reply.message, /alternative/i);
        assert.match(reply.offer!.name, /chicken/i);
        assert.ok(reply.offer!.spice_level <= 1);
      } else {
        assert.equal(reply.state, "blocked", reply.message);
      }
      assert.ok(!reply.trace.some((t) => t.name === "add_to_cart"));
      assert.equal((await say("view cart")).cart?.items.length, 0);
    }
  }
});
test("a mild preference carries over and an explicit change after no match keeps other limits", async (t) => {
  const { user } = await setup(t);
  const { say } = await user(unrestricted);
  const saved = await say("Nothing spicy please");
  assert.equal(saved.state, "clarify");
  assert.match(saved.message, /keep it mild/i);
  assert.ok((await say("order masala dosa")).cart!.items[0].spice_level <= 1);
  const other = await user(unrestricted);
  const miss = await other.say(
    "Order pav bhaji, skip anything spicy under 300 without peanuts",
  );
  assert.equal(miss.state, "blocked");
  const retry = await other.say("Actually, order a spicy pav bhaji");
  assert.equal(retry.state, "preview");
  assert.ok(retry.cart!.items[0].spice_level >= 4);
  assert.equal(retry.cart?.max_total, 299);
  assert.deepEqual(retry.cart?.exclude_allergens, ["peanut"]);
});

test("typo exclusions stop conflicting menu items but allow an eligible preview", async (t) => {
  const { user, orders } = await setup(t);
  for (const [dish, typo, label] of [
    ["pav bhaji", "gluton", "gluten"],
    ["gulab jamun", "diary", "dairy"],
    ["chicken kathi roll", "gluetn", "gluten"],
    ["lemon rice", "peenuts", "peanut"],
    ["lemon rice", "pea nuts", "peanut"],
  ]) {
    const { say, raw } = await user(unrestricted);
    const first = await say("Order " + dish);
    assert.equal(first.state, "preview");
    const item = first.cart!.items[0];
    assert.ok(item.allergens.some((a) => a === label));
    await say("clear cart");
    const reply = await say("Order " + dish + ", no " + typo);
    assert.equal(reply.state, "blocked", reply.message);
    assert.ok(reply.message.includes(label));
    assert.ok(!reply.trace.some((t) => t.name === "add_to_cart"));
    const direct = await raw({ dish_id: item.id }, "/api/cart/add");
    assert.equal((await direct.json()).code, "ALLERGEN_CONFLICT");
    assert.equal((await say("view cart")).cart!.items.length, 0);
  }
  const { say } = await user(unrestricted);
  const eligible = await say("Order masala dosa, no peenuts or gluetn");
  assert.equal(eligible.state, "preview", eligible.message);
  assert.deepEqual(
    new Set(eligible.cart!.exclude_allergens),
    new Set(["gluten", "peanut"]),
  );
  assert.equal(orders(), 0);
});

test("a pending spelling question revokes approval, blocks writes and survives clear cart", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user(unrestricted);
  const preview = await say("order masala dosa");
  assert.equal(preview.state, "preview");
  const prompt = await say("order egg fried rice, no soyy");
  assert.equal(prompt.state, "clarify");
  assert.match(prompt.message, /no soy/i);
  assert.deepEqual(prompt.trace, []);
  assert.equal((await say("yes")).state, "clarify");
  assert.deepEqual((await say("view cart")).cart!.items, preview.cart!.items);
  await say("clear cart");
  const direct = await raw(
    { dish_id: preview.cart!.items[0].id },
    "/api/cart/add",
  );
  assert.equal((await direct.json()).code, "UNVERIFIED_ALLERGY");
  assert.equal((await say("no soy")).state, "clarify");
  assert.equal((await say("view cart")).cart!.items.length, 0);
  const fresh = await say("order masala dosa");
  assert.equal(fresh.state, "preview");
  assert.deepEqual(fresh.cart!.exclude_allergens, ["soy"]);
  assert.equal(orders(), 0);
});

test("multiple uncertain ingredients require separate answers and respect user isolation", async (t) => {
  const { user, orders } = await setup(t);
  const a = await user(unrestricted),
    b = await user(unrestricted);
  assert.match((await a.say("no dary and soyy")).message, /no dairy/i);
  assert.match((await a.say("no dairy")).message, /no soy/i);
  assert.equal((await a.say("order masala dosa")).state, "clarify");
  assert.equal((await b.say("order gulab jamun")).state, "preview");
  await a.say("no soy");
  assert.equal((await a.say("order gulab jamun")).state, "blocked");
  const valid = await a.say("order masala dosa");
  assert.deepEqual(
    new Set(valid.cart!.exclude_allergens),
    new Set(["dairy", "soy"]),
  );
  assert.equal(orders(), 0);
});

test("a spelling correction cannot erase an unknown allergen or turn a reaction into an order", async (t) => {
  const { user } = await setup(t);
  for (const message of [
    "I'm allergic to sesame and peenuts, order dosa",
    "I am allergic to gluton and sesame",
    "order lemon rice, no peann", // equally close to peanut and pecan
    "peenuts make me sick",
  ]) {
    const { say } = await user(unrestricted);
    const warning = await say(message);
    assert.equal(warning.state, "blocked", message);
    assert.deepEqual(warning.trace, []);
    assert.equal(
      (
        await say(
          message.includes("sesame") ? "Order masala dosa" : "Order lemon rice",
        )
      ).state,
      "blocked",
    );
  }
});

test("Roman Hindi and mixed-language typo exclusions survive another order", async (t) => {
  const { user } = await setup(t);
  for (const phrase of [
    "moongfali nahi chahiye",
    "peenuts nahi chahiye",
    "bina moongfaali ke dosa chahiye",
  ]) {
    const { say } = await user(unrestricted);
    const reply = await say(phrase);
    if (phrase.startsWith("bina")) {
      assert.equal(reply.state, "preview", reply.message);
      assert.ok(reply.cart!.exclude_allergens.includes("peanut"));
    }
    await say("clear cart");
    assert.equal((await say("order lemon rice")).state, "blocked", phrase);
  }
});

test("standalone heat preferences ask for a dish, then find a compatible version", async (t) => {
  const { user, orders } = await setup(t);
  for (const phrase of [
    "I don't like spicy food",
    "I don’t enjoy very spicy dishes",
    "I do not like heat",
    "Please keep it mild",
    "no spicy food please",
    "I prefer mild meals",
    "spicy nahi",
    "Mujhe teekha nahi chahiye",
    "spicy nahin please",
  ]) {
    const { say } = await user(unrestricted);
    const saved = await say(phrase);
    assert.equal(saved.state, "clarify", phrase);
    assert.match(saved.message, /keep it mild/i);
    assert.deepEqual(saved.trace, []);
    assert.equal((await say("yes")).state, "clarify");
    assert.deepEqual((await say("view cart")).cart?.items, []);
    const meal = await say("Order hakka noodles");
    assert.equal(meal.state, "preview", phrase + " " + meal.message);
    assert.match(meal.cart!.items[0].name, /hakka noodles/i);
    assert.ok(meal.cart!.items[0].spice_level <= 1);
  }
  assert.equal(orders(), 0);
});

test("saved low heat limits alternatives and survives separate diet and ingredient turns", async (t) => {
  const { user } = await setup(t);
  const a = await user(unrestricted);
  await a.say("I dislike spicy food");
  const alt = await a.say("order chicken kathi roll");
  assert.equal(alt.state, "suggestion", alt.message);
  assert.ok(alt.offer!.spice_level <= 1);
  assert.ok(!alt.trace.some((x) => x.name === "add_to_cart"));
  const b = await user(unrestricted);
  await b.say("spicy nahi, no peanuts");
  assert.equal((await b.say("I'm vegetarian")).state, "clarify");
  assert.deepEqual((await b.say("view cart")).cart?.items, []);
  assert.equal((await b.say("Order pav bhaji under 300")).state, "blocked");
  const hot = await b.say("Actually, order a spicy pav bhaji");
  assert.equal(hot.state, "preview", hot.message);
  assert.ok(hot.cart!.items[0].spice_level >= 4);
  assert.equal(hot.cart!.items[0].veg_type, "veg");
  assert.deepEqual(hot.cart?.exclude_allergens, ["peanut"]);
  assert.equal(hot.cart?.max_total, 299);
});

test("heat questions read the level without approving or reversing the preference", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  await say("I prefer mild food");
  assert.equal((await say("Is it spicy?")).state, "clarify");
  assert.equal((await say("Order pav bhaji")).state, "blocked");
  const dish = await say("order masala dosa");
  assert.equal(dish.state, "preview", dish.message);
  const answer = await say("How spicy is it?");
  assert.match(
    answer.message,
    new RegExp("spice level " + dish.cart!.items[0].spice_level + " out of 5"),
  );
  assert.deepEqual(
    answer.trace.map((t) => t.name),
    ["view_cart"],
  );
  assert.equal((await say("yes")).state, "clarify");
  assert.deepEqual((await say("view cart")).cart?.items, dish.cart!.items);
  assert.equal(orders(), 0);
});

test("a new mild preference blocks an old hot cart until edited and stays session scoped", async (t) => {
  const { user, orders } = await setup(t);
  const a = await user(unrestricted),
    b = await user(unrestricted);
  const hot = await a.say("order pav bhaji");
  assert.equal(hot.state, "preview");
  assert.ok(hot.cart!.items[0].spice_level > 1);
  await a.say("keep it mild");
  assert.equal((await a.say("yes")).state, "clarify");
  const review = await a.say("checkout");
  assert.equal(review.state, "blocked");
  assert.match(review.message, /spice level/i);
  assert.equal((await b.say("order pav bhaji")).state, "preview");
  assert.deepEqual((await a.say("remove it")).cart?.items, []);
  const direct = await a.raw(
    { dish_id: hot.cart!.items[0].id },
    "/api/cart/add",
  );
  assert.equal((await direct.json()).code, "SPICE_CONFLICT");
  assert.equal((await a.say("order pav bhaji")).state, "blocked");
  await a.say("clear cart");
  assert.equal((await a.say("order pav bhaji")).state, "preview");
  assert.equal(orders(), 0);
});

test("a dislike clause keeps explicit dish requests, refusals and mixed approvals distinct", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  assert.equal(
    (await say("I don't like spicy food, no peanuts")).state,
    "clarify",
  );
  assert.equal(
    (await say("I don't like spicy food, don't order dosa")).state,
    "blocked",
  );
  assert.equal((await say("haan spicy nahi")).state, "blocked");
  assert.deepEqual((await say("view cart")).cart?.items, []);
  const order = await say("I don't like spicy food, order masala dosa");
  assert.equal(order.state, "preview", order.message);
  assert.ok(order.cart!.items[0].spice_level <= 1);
  assert.deepEqual(order.cart!.exclude_allergens, ["peanut"]);
  assert.equal((await say("I don't like spicy food, yes")).state, "clarify");
  assert.equal(orders(), 0);
});

test("an explicit preference change replaces the spice choice and a usual is filtered", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  await say("order pav bhaji");
  assert.equal((await say("yes")).state, "placed");
  await say("spicy nahi");
  const usual = await say("my usual");
  assert.equal(usual.state, "clarify", usual.message);
  assert.equal(usual.offer, undefined);
  assert.equal((await say("I prefer spicy food")).state, "clarify");
  const hot = await say("order pav bhaji");
  assert.equal(hot.state, "preview");
  assert.ok(hot.cart!.items[0].spice_level >= 4);
  assert.equal(orders(), 1);
});

test("natural cancellation requests identify a placed order and require a separate approval", async (t) => {
  const { user } = await setup(t);
  for (const [phrase, answer] of [
    ["Please cancel it", "yes"],
    ["I’ve changed my mind", "confirm cancellation"],
    ["Cancel my most recent order", "Yes, cancel it."],
    ["I don't want that order anymore", "yes please"],
    ["Could you please cancel this one?", "yes"],
    ["I'd like to cancel my order please", "confirm"],
    ["I no longer want this order", "yes, cancel the order"],
  ]) {
    const { say } = await user(unrestricted);
    const cart = await say("order masala dosa");
    const placed = await say("yes");
    assert.equal(placed.state, "placed");
    const request = await say(phrase);
    assert.equal(request.state, "confirm_cancel", phrase);
    assert.equal(request.order?.order_id, placed.order_id);
    assert.equal(request.order?.status, "PLACED");
    assert.ok(request.message.includes(placed.order_id!));
    assert.ok(request.message.includes("₹" + cart.cart!.total));
    assert.ok(request.message.includes(cart.cart!.items[0].name));
    assert.deepEqual(
      request.trace.map((t) => t.name),
      ["track_order"],
    );
    const done = await say(answer);
    assert.equal(done.state, "cancelled", answer);
    assert.equal(done.order_id, placed.order_id);
    assert.deepEqual(
      done.trace.map((t) => t.name),
      ["cancel_order"],
    );
    assert.equal((await say("yes")).state, "clarify");
    const repeat = await say("cancel the last order");
    assert.equal(repeat.state, "tracking");
    assert.equal(repeat.order?.status, "CANCELLED");
    assert.deepEqual(
      repeat.trace.map((t) => t.name),
      ["track_order"],
    );
  }
});

test("cancelling a suggestion or checkout never targets an earlier placed order", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  await say("order masala dosa");
  const earlier = await say("yes");
  const offer = await say("suggest something spicy");
  assert.equal(offer.state, "suggestion");
  assert.equal((await say("I've changed my mind")).state, "declined");
  assert.equal((await say("yes")).state, "clarify");
  // The earlier preference for spicy food still applies.
  const preview = await say("order pav bhaji");
  assert.equal(preview.state, "preview");
  assert.equal((await say("please cancel it")).state, "declined");
  assert.equal((await say("yes")).state, "clarify");
  assert.deepEqual((await say("view cart")).cart!.items, preview.cart!.items);
  const status = await say("track");
  assert.equal(status.order?.order_id, earlier.order_id);
  assert.equal(status.order?.status, "PLACED");
  assert.equal(orders(), 1);
  const large = await user({ ...unrestricted, budget: 50 });
  await large.say("order masala dosa");
  assert.equal((await large.say("yes")).state, "confirm_again");
  assert.equal((await large.say("cancel it")).state, "declined");
  assert.equal((await large.say("yes")).state, "clarify");
  assert.equal(orders(), 1);
});

test("checkout replies, refusals, questions and stale chat buttons cannot approve cancellation", async (t) => {
  const { user } = await setup(t);
  const { say, raw } = await user(unrestricted);
  await say("order masala dosa");
  const purchase = await say("yes");
  for (const reply of [
    "place it",
    "yes, place the order",
    "no",
    "don't cancel it",
    "I changed my mind",
    "keep it",
    "yes, how long will it take?",
    "yes?",
    "ok, order idli",
    "please cancel it and order a dosa",
  ]) {
    const prompt = await say("cancel my order");
    assert.equal(prompt.state, "confirm_cancel");
    const response = await say(reply);
    assert.ok(["clarify", "declined"].includes(response.state), reply);
    assert.ok(
      !response.trace.some(
        (t) => t.name === "cancel_order" || t.name === "add_to_cart",
      ),
    );
    assert.equal((await say("yes")).state, "clarify");
    assert.equal((await say("track")).order?.status, "PLACED");
  }
  const confirmation = await say("cancel it");
  const stale = await raw({ reply_to: purchase.turn_id, message: "yes" });
  assert.equal((await stale.json()).code, "STALE_REPLY");
  assert.equal((await say("no")).state, "declined");
  const replay = await raw({ reply_to: confirmation.turn_id, message: "yes" });
  assert.equal((await replay.json()).code, "STALE_REPLY");
  assert.equal((await say("track")).order?.status, "PLACED");
});

test("cancellation resolves a tracked order separately from the latest order", async (t) => {
  const { user } = await setup(t);
  const { say } = await user(unrestricted);
  await say("order masala dosa");
  const first = await say("yes");
  await say("order rasmalai");
  const last = await say("yes");
  assert.equal(last.state, "placed");
  await say("track " + first.order_id);
  assert.equal((await say("cancel it")).order?.order_id, first.order_id);
  await say("no");
  await say("track " + first.order_id);
  const ask = await say("cancel the last order");
  assert.equal(ask.order?.order_id, last.order_id);
  assert.equal((await say("yes")).order?.order_id, last.order_id);
  assert.equal((await say("track " + first.order_id)).order?.status, "PLACED");
  await say("view cart");
  const ambiguous = await say("please cancel it");
  assert.equal(ambiguous.state, "clarify");
  assert.match(ambiguous.message, /order ID/i);
  const resolved = await say(first.order_id!);
  assert.equal(resolved.state, "confirm_cancel");
  assert.equal(resolved.order?.order_id, first.order_id);
  assert.equal((await say("yes")).state, "cancelled");
});

test("cancellation never guesses an invalid or foreign ID, mixed request or missing order", async (t) => {
  const { user } = await setup(t);
  const alice = await user(unrestricted),
    bob = await user(unrestricted);
  await alice.say("order masala dosa");
  const placed = await alice.say("yes");
  assert.equal((await bob.say("please cancel it")).state, "clarify");
  assert.equal((await bob.say(placed.order_id!)).state, "blocked");
  assert.equal(
    (await bob.say("cancel order " + placed.order_id)).state,
    "blocked",
  );
  assert.equal((await bob.say("yes")).state, "clarify");
  for (const message of [
    "Can I cancel this order?",
    "cancel order #812",
    "cancel order " + placed.order_id + " and another one",
    "cancel all orders",
    "cancel the last order if it's late",
    "yes, cancel it",
  ]) {
    const reply = await alice.say(message);
    assert.equal(reply.state, "clarify", message);
    assert.deepEqual(reply.trace, []);
    assert.equal((await alice.say("yes")).state, "clarify");
    assert.equal((await alice.say("track")).order?.status, "PLACED");
  }
  assert.equal(
    (await alice.say("please cancel order ID: " + placed.order_id)).state,
    "confirm_cancel",
  );
});

test("cancellation rechecks preparation at confirmation and leaves unresolved allergens active", async (t) => {
  const { user, tick } = await setup(t);
  const { say } = await user(unrestricted);
  await say("order masala dosa");
  await say("yes");
  assert.equal((await say("no soyy")).state, "clarify");
  tick(31_000);
  const prompt = await say("please cancel my last order");
  assert.equal(prompt.state, "confirm_cancel");
  assert.equal(prompt.order?.status, "ACCEPTED");
  tick(30_000);
  const late = await say("yes");
  assert.equal(late.state, "blocked");
  assert.match(late.message, /preparation/i);
  const current = await say("cancel order");
  assert.equal(current.state, "tracking");
  assert.equal(current.order?.status, "PREPARING");
  assert.deepEqual(
    current.trace.map((t) => t.name),
    ["track_order"],
  );
  assert.match((await say("order masala dosa")).message, /no soy/i);
});

test("cancellation stays local even if a cloud interpreter would propose food", async (t) => {
  let calls = 0;
  const { user } = await setup(
    t,
    fakeCloud(() => {
      calls++;
      return {
        wants: "masala dosa",
        action: "add",
        query: "masala dosa",
        avoids: [],
        allergies: [],
      };
    }),
  );
  const { say } = await user(unrestricted);
  assert.equal((await say("order masala dosa")).state, "preview");
  assert.equal((await say("yes")).state, "placed");
  const before = calls;
  const prompt = await say("Could you cancel it?");
  assert.equal(prompt.state, "confirm_cancel");
  assert.equal((await say("yes, cancel it")).state, "cancelled");
  assert.equal(calls, before);
});

test("accepting a substitute identifies the offered dish, then waits for checkout", async (t) => {
  const { user, orders } = await setup(t);
  for (const accept of [
    "yes",
    "haan",
    "confirm",
    "sure, go ahead",
    "add it",
    "Yes, add that one",
    "I’ll take it",
    "go with the alternative",
    "add the substitute to my cart",
  ]) {
    const { say } = await user(unrestricted);
    const offer = await say("order 2 paneer tikka");
    assert.equal(offer.state, "suggestion", offer.message);
    assert.deepEqual(offer.offerInfo?.alternative, {
      requested: "paneer tikka",
      ingredient: "paneer",
    });
    assert.equal(offer.offerInfo?.quantity, 2);
    assert.ok(offer.message.includes("2 × " + offer.offer!.name));
    assert.ok(offer.message.includes("₹" + 2 * offer.offer!.price));
    assert.match(offer.message, /ask again before placing/i);
    assert.ok(
      !offer.trace.some(
        (t) => t.name === "add_to_cart" || t.name === "place_order",
      ),
    );
    const prior = Number(orders());
    const cart = await say(accept);
    assert.equal(cart.state, "preview", accept + " " + cart.message);
    assert.equal(cart.cart!.items.length, 1);
    assert.equal(cart.cart!.items[0].id, offer.offer!.id);
    assert.equal(cart.cart!.items[0].quantity, 2);
    assert.equal(cart.cart!.total, 2 * offer.offer!.price);
    assert.match(cart.message, /alternative added.*place this order\?/i);
    assert.deepEqual(
      cart.trace.map((t) => t.name),
      ["add_to_cart", "preview_order"],
    );
    assert.equal(orders(), prior);
    const done = await say("yes");
    assert.equal(done.state, "placed");
    assert.equal(orders(), prior + 1);
  }
});

test("offer questions are read-only and preserve the same alternative through a fresh choice", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  const offer = await say("order 2 paneer tikka under 900");
  assert.equal(offer.state, "suggestion", offer.message);
  for (const question of [
    "why this one?",
    "yes, how long will it take?",
    "how much?",
    "What are the allergens?",
    "Is it spicy?",
    "Does it contain dairy?",
    "is it vegetarian?",
  ]) {
    const reply = await say(question);
    assert.equal(reply.state, "suggestion", question + " " + reply.message);
    assert.equal(reply.offer!.id, offer.offer!.id);
    assert.deepEqual(reply.offerInfo, offer.offerInfo);
    assert.deepEqual(
      reply.trace.map((t) => t.name),
      ["view_cart"],
    );
    assert.ok(reply.message.includes("₹" + offer.offer!.price * 2));
    assert.ok(reply.message.includes(offer.offer!.eta_minutes + " min"));
    if (/allergens|spicy|dairy|vegetarian/i.test(question)) {
      assert.ok(
        reply.message.includes("Spice level " + offer.offer!.spice_level),
      );
      for (const a of offer.offer!.allergens)
        assert.ok(reply.message.includes(a.replace("_", " ")));
    }
  }
  const accepted = await say("add it");
  assert.equal(accepted.state, "preview", accepted.message);
  assert.equal(accepted.cart!.items[0].id, offer.offer!.id);
  assert.equal(accepted.cart!.items[0].quantity, 2);
  assert.equal(accepted.cart!.max_total, 899);
  assert.equal(orders(), 0);
});

test("declined, missing, conditional and repeated offer references never select unrelated food", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  assert.equal((await say("add it")).state, "clarify");
  for (const response of [
    "no thanks",
    "skip that",
    "I'll pass",
    "add that one if it's available",
    "yes, but only if it's mild",
    "yes, make it two if under 850",
    "yes and add a dessert",
  ]) {
    const a = await user(unrestricted);
    assert.equal((await a.say("order paneer tikka")).state, "suggestion");
    const declined = await a.say(response);
    assert.ok(["declined", "clarify"].includes(declined.state), response);
    assert.equal((await a.say("add it")).state, "clarify");
    assert.deepEqual((await a.say("view cart")).cart!.items, []);
  }
  const offer = await say("order chicken biryani");
  const cart = await say("add it");
  assert.equal(cart.cart!.items[0].id, offer.offer!.id);
  assert.equal((await say("add it")).state, "clarify");
  assert.deepEqual((await say("view cart")).cart!.items, cart.cart!.items);
  assert.equal(orders(), 0);
});

test("a revised alternative retains its reason and the user accepts only the latest option", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user(unrestricted);
  const offer = await say("order paneer tikka");
  const revised = await say("something cheaper");
  assert.equal(revised.state, "suggestion", revised.message);
  assert.deepEqual(
    revised.offerInfo?.alternative,
    offer.offerInfo?.alternative,
  );
  assert.ok(revised.offer!.price < offer.offer!.price);
  assert.notEqual(revised.offer!.id, offer.offer!.id);
  assert.equal(
    (await raw({ message: "yes", reply_to: offer.turn_id })).status,
    409,
  );
  const preview = await say("accept the alternative");
  assert.equal(preview.cart!.items[0].id, revised.offer!.id);
  assert.equal(orders(), 0);
});

test("changing the cart outside the offer invalidates acceptance even if it becomes empty again", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user(unrestricted);
  const offer = await say("order paneer tikka");
  assert.equal(
    (await raw({ dish_id: offer.offer!.id }, "/api/cart/add")).status,
    200,
  );
  assert.equal((await raw({}, "/api/cart/clear")).status, 200);
  const stale = await say("yes");
  assert.equal(stale.state, "blocked");
  assert.match(stale.message, /cart changed/i);
  assert.ok(
    stale.trace.some(
      (t) => t.name === "add_to_cart" && t.code === "CART_CHANGED" && !t.ok,
    ),
  );
  assert.deepEqual((await say("view cart")).cart!.items, []);
  assert.equal(orders(), 0);
});

test("substitute approval preserves extra confirmation and allergy warnings supersede the offer", async (t) => {
  const { user, orders } = await setup(t);
  const a = await user({ ...unrestricted, budget: 50 });
  const offer = await a.say("order paneer tikka");
  const preview = await a.say("make it two");
  assert.equal(preview.state, "preview");
  assert.match(preview.message, /alternative added/i);
  assert.equal(preview.cart!.items[0].id, offer.offer!.id);
  assert.equal(preview.cart!.items[0].quantity, 2);
  assert.equal((await a.say("yes")).state, "confirm_again");
  assert.equal(orders(), 0);
  assert.equal((await a.say("yes")).state, "placed");
  const b = await user(unrestricted);
  await b.say("order paneer tikka");
  const warning = await b.say("Does it contain dairy? I'm allergic to dairy");
  assert.ok(!warning.trace.some((t) => t.name === "add_to_cart"));
  assert.equal((await b.say("yes")).state, "clarify");
  assert.equal((await b.say("order gulab jamun")).state, "blocked");
  assert.equal(orders(), 1);
});

test("all supported regional receipts distinguish substitute acceptance from ordering", async (t) => {
  const { translations } = await import("../src/languages.ts");
  const { user, orders } = await setup(t);
  for (const [language, labels] of Object.entries(translations)) {
    const { raw } = await user(unrestricted);
    const proposal = await (
      await raw({ message: "order paneer tikka", language })
    ).json();
    assert.equal(proposal.state, "suggestion", language);
    assert.ok(proposal.message.includes(labels.askAlternative), language);
    assert.ok(proposal.message.includes("paneer tikka"));
    const cart = await (
      await raw({ message: labels.yes, reply_to: proposal.turn_id, language })
    ).json();
    assert.equal(cart.state, "preview", language);
    assert.equal(cart.cart.items[0].id, proposal.offer.id);
    assert.ok(
      cart.message.includes(labels.addedAlternative) &&
        cart.message.includes(labels.askPlace),
      language,
    );
  }
  assert.equal(orders(), 0);
});

test("modified reaction verbs stop checkout and preserve unresolved warnings", async (t) => {
  const { user, orders } = await setup(t);
  for (const warning of [
    "I reacted severely to mustard, get me idli",
    "I had an adverse reaction to egg fried rice. Order a dosa",
    "I react really poorly to sesame seeds",
    "I react strongly to peanuts and sesame, please add idli",
  ]) {
    const { say } = await user({ ...profile, allergens: [] });
    const before = await say("Order one idli");
    assert.equal(before.state, "preview");
    const report = await say(warning);
    assert.equal(report.state, "blocked", warning);
    assert.match(report.message, /verify/i);
    assert.equal(report.trace.length, 0);
    // A bare yes has no pending approval. A new checkout remains blocked.
    const stale = await say("yes");
    assert.equal(stale.state, "clarify");
    assert.ok(!stale.trace.some((t) => t.name === "place_order"));
    assert.equal((await say("preview")).state, "blocked");
    assert.equal((await say("order idli")).state, "blocked");
    assert.deepEqual((await say("view cart")).cart?.items, before.cart?.items);
  }
  assert.equal(orders(), 0);
});
test("known reaction triggers remain excluded across requests", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, allergens: [] });
  assert.equal(
    (await say("I react very strongly to peanuts")).state,
    "blocked",
  );
  const receipt = await say("Get me an idli");
  assert.equal(receipt.state, "preview");
  assert.ok(receipt.cart?.exclude_allergens.includes("peanut"));
});
test("price questions, undecided diners and reported tastes do not order dishes", async (t) => {
  const { user, orders } = await setup(t);
  for (const next of [
    "How much does an idli cost?",
    "What is the cost of medu vada?",
    "Our neighbour prefers paneer",
    "I haven't decided between dosa and idli",
  ]) {
    const { say } = await user();
    const reply = await say(next);
    assert.ok(
      !reply.trace.some((t) =>
        ["add_to_cart", "place_order", "preview_order"].includes(t.name),
      ),
      next,
    );
    if (next.includes("?")) {
      assert.equal(reply.state, "suggestion", next);
      assert.ok(reply.message.includes("₹"));
    }
    assert.deepEqual((await say("view cart")).cart?.items, []);
  }
  assert.equal(orders(), 0);
});
test("polite cart edits resolve a unique line and keep ambiguous requests read-only", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  assert.equal(
    (await say("I would like two idlis from Chaat Hub 1")).cart?.items[0]
      .quantity,
    2,
  );
  assert.equal(
    (await say("Triple the quantity please")).cart?.items[0].quantity,
    6,
  );
  assert.equal((await say("Go back to two")).cart?.items[0].quantity, 2);
  const both = await say("Add medu vada");
  assert.equal(both.cart?.items.length, 2);
  assert.equal((await say("Remove this one please")).state, "clarify");
  assert.deepEqual((await say("Show my basket")).cart?.items, both.cart?.items);
  const rest = await say("Remove only the idlis please");
  assert.equal(rest.cart?.items.length, 1);
  assert.match(rest.cart!.items[0].name, /vada/i);
  assert.equal((await say("Remove that please")).cart?.items.length, 0);
  assert.equal(orders(), 0);
});
test("coordinated negative heat requests use the mild filter", async (t) => {
  const { user } = await setup(t);
  for (const input of [
    "Order dosa, skip anything spicy or hot",
    "Order idli, no hot and spicy food",
  ]) {
    const { say } = await user();
    const r = await say(input);
    assert.equal(r.state, "preview", input);
    assert.ok(r.cart!.items.every((d) => d.spice_level <= 1));
  }
});

test("batch additions, removal and scaling issue one preview per edit and require a fresh yes", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 1000 });
  const first = await say("Add two dosas and one idli");
  assert.equal(first.state, "preview");
  assert.deepEqual(
    first.cart?.items.map((i) => i.quantity),
    [2, 1],
  );
  assert.equal(
    first.trace.filter((t) => t.name === "edit_cart" && t.ok).length,
    1,
  );
  assert.equal(
    first.trace.filter((t) => t.name === "preview_order" && t.ok).length,
    1,
  );
  assert.equal(first.trace.filter((t) => t.name === "add_to_cart").length, 0);
  const next = await say("Remove the dosa and double the idli");
  assert.equal(next.cart!.version, first.cart!.version + 1);
  assert.equal(next.cart!.items.length, 1);
  assert.equal(next.cart!.items[0].id, first.cart!.items[1].id);
  assert.equal(next.cart!.items[0].quantity, 2);
  const revision = await say("Yes, but add one more idli");
  assert.equal(revision.cart!.items[0].id, next.cart!.items[0].id);
  assert.equal(revision.cart!.items[0].quantity, 3);
  assert.equal(revision.state, "preview");
  assert.equal(orders(), 0);
  assert.equal((await say("yes")).state, "placed");
  assert.equal(orders(), 1);
});
test("batch failures preserve the original cart and cannot silently place an order", async (t) => {
  const { user, orders } = await setup(t);
  for (const input of [
    "Make the idli two and add Chettinad chicken",
    "Double the idli and add lemon rice",
    "Make the idli three and add a medu vada under ₹700",
    "Add a dosa and remove the brownie",
    "Add a dosa and add a medu vada if possible",
    "Remove the idli and double the idli",
    "Double idli and add 101 dosas",
    "Remove idli and order gulab jamun",
  ]) {
    const { say } = await user({ ...profile, budget: 2000 });
    const first = await say("Get idli from Chaat Hub 1");
    assert.equal(first.state, "preview");
    const failed = await say(input);
    assert.ok(["blocked", "clarify"].includes(failed.state), input);
    assert.ok(
      !failed.trace.some(
        (t) => t.name === "preview_order" || t.name === "place_order",
      ),
    );
    assert.equal((await say("yes")).state, "clarify");
    assert.deepEqual((await say("show cart")).cart, first.cart, input);
  }
  assert.equal(orders(), 0);
});
test("compound changes support replacing a line, clearing the last two and checking the combined cap", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  const first = await say(
    "Order two idlis and a medu vada from Chaat Hub 1 under 1400",
  );
  assert.equal(first.state, "preview");
  assert.equal(first.cart?.max_total, 1399);
  const swapped = await say(
    "Swap the idli for masala dosa and double the vada",
  );
  assert.equal(swapped.state, "preview");
  assert.deepEqual(
    swapped.cart?.items.map((i) => i.quantity),
    [2, 2],
  );
  assert.ok(swapped.cart?.items.some((i) => i.name.includes("Masala Dosa")));
  const last = await say("Remove the dosa and remove the vada");
  assert.equal(last.state, "cart");
  assert.equal(last.cart?.items.length, 0);
  assert.ok(!last.trace.some((t) => t.name === "preview_order"));
  assert.equal(orders(), 0);
});
test("multiple items over the default budget ask before adding and still require both checkout approvals", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user();
  const question = await say("Order one dosa and an idli");
  assert.equal(question.state, "clarify");
  assert.match(question.message, /₹500/);
  assert.ok(!question.trace.some((t) => t.name === "edit_cart"));
  assert.equal((await say("yes")).state, "preview");
  assert.equal((await say("yes")).state, "confirm_again");
  assert.equal(orders(), 0);
  assert.equal((await say("yes")).state, "placed");
  assert.equal(orders(), 1);
});
test("an unavailable dessert cannot commit half a cheaper replacement", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  const first = await say("Get me paneer");
  assert.equal(first.state, "preview");
  const failed = await say(
    "Replace paneer with something cheaper and add dessert",
  );
  assert.equal(failed.state, "blocked");
  assert.deepEqual((await say("view cart")).cart, first.cart);
  const ok = await say(
    "Replace paneer with something cheaper and add one jeera rice",
  );
  assert.equal(ok.state, "preview");
  assert.equal(ok.cart!.items.length, 2);
  assert.ok(ok.cart!.items[0].price < first.cart!.items[0].price);
  assert.match(ok.cart!.items[1].name, /jeera rice/i);
});

test("numbered options retain distinct IDs, counts and price questions without approving checkout", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  const first = await say("Suggest two dosas");
  const second = await say("What else?");
  assert.equal(first.offerInfo?.number, 1);
  assert.equal(second.offerInfo?.number, 2);
  assert.notEqual(first.offer!.id, second.offer!.id);
  assert.equal((await say("What is the price?")).offerInfo?.number, 2);
  const back = await say("Go back to my previous selection");
  assert.equal(back.offer!.id, first.offer!.id);
  assert.equal(
    (await say("How much was the second option?")).offer?.id,
    second.offer!.id,
  );
  assert.equal((await say("view cart")).cart?.total, 0);
  const picked = await say("Give me the second option you showed earlier");
  assert.equal(picked.state, "preview");
  assert.equal(picked.cart!.items[0].id, second.offer!.id);
  assert.equal(picked.cart!.items[0].quantity, 2);
  assert.equal(orders(), 0);
  assert.equal((await say("yes")).state, "placed");
  assert.equal((await say("Add option 1")).state, "clarify");
});
test("missing, conditional, stale and expired options cannot add a dish", async (t) => {
  const { user, orders, tick } = await setup(t);
  const a = await user(),
    b = await user();
  await a.say("Suggest idli");
  for (const input of [
    "Add option 7",
    "I'll take the first option if it is available",
    "Don't add the first option",
    "Give me the first option?",
  ]) {
    const r = await a.say(input);
    assert.ok(
      !r.trace.some(
        (t) => t.name === "add_to_cart" || t.name === "place_order",
      ),
      input,
    );
  }
  assert.equal((await b.say("Add the first option")).state, "clarify");
  await a.raw({ dish_id: "D0005" }, "/api/cart/add");
  assert.equal((await a.say("add option 1")).state, "blocked");
  assert.equal((await a.say("show cart")).cart!.items[0].quantity, 1);
  await b.say("Suggest dosa");
  tick(31 * 60000);
  const expired = await (
    await b.raw({ message: "Add the first option" })
  ).json();
  assert.equal(expired.state, "clarify");
  assert.equal(orders(), 0);
});
test("a remembered suggestion is checked against newer allergen and budget restrictions", async (t) => {
  const { user } = await setup(t);
  for (const guard of [
    "I'm allergic to peanuts",
    "My budget is ₹50",
    "I react badly to sesame",
  ]) {
    const { say } = await user({ ...profile, allergens: [] });
    const offered = await say("Suggest lemon rice from Chaat Hub 1");
    assert.ok(offered.offer?.allergens.includes("peanut"));
    await say(guard);
    assert.equal((await say("Add the first option")).state, "blocked", guard);
    assert.equal((await say("view cart")).cart!.items.length, 0);
  }
});
test("undo restores the last basket once, including original quantities, and reissues approval", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  const first = await say("Order two dosas and one idli");
  const next = await say("Keep everything except the last item");
  assert.deepEqual(next.cart!.items, [first.cart!.items[0]]);
  const restored = await say("Go back to my previous selection");
  assert.equal(restored.state, "preview");
  assert.deepEqual(restored.cart!.items, first.cart!.items);
  assert.equal(restored.cart!.version, next.cart!.version + 1);
  assert.ok(restored.trace.some((t) => t.name === "restore_cart" && t.ok));
  assert.equal((await say("Undo")).state, "clarify");
  assert.equal((await say("yes")).state, "clarify");
  const updated = await say("Make the second item two");
  assert.deepEqual(
    updated.cart!.items.map((i) => i.quantity),
    [2, 2],
  );
  assert.equal((await say("remove the fourth item")).state, "clarify");
  assert.equal((await say("undo my last change")).state, "preview");
  assert.equal(orders(), 0);
  assert.equal((await say("yes")).state, "placed");
  assert.equal((await say("undo")).state, "clarify");
});
test("external cart changes invalidate undo and positional edits until reviewed", async (t) => {
  const { user } = await setup(t);
  const { say, raw } = await user({ ...profile, budget: 2000 });
  await say("Order idli from Chaat Hub 1");
  await say("Make it two");
  const outside = await (
    await raw({ dish_id: "D0008" }, "/api/cart/add")
  ).json();
  assert.equal((await say("Remove the last item")).state, "blocked");
  assert.equal((await say("Undo")).state, "blocked");
  assert.equal((await say("Remove the last item")).state, "blocked");
  assert.deepEqual((await say("view cart")).cart?.items, outside.items);
  assert.equal((await say("remove last item")).cart?.items.length, 1);
});
test("a prior order needs an empty cart, fresh confirmation and an available milder variant", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...profile, budget: 2000 });
  const first = await say("Get me two idlis from Chaat Hub 1");
  assert.equal((await say("yes")).state, "placed");
  const repeat = await say("Same as last time, but less spicy");
  assert.equal(repeat.state, "preview");
  const dish = repeat.cart!.items[0];
  assert.match(dish.name, /idli/i);
  assert.equal(dish.quantity, 2);
  assert.ok(dish.spice_level < first.cart!.items[0].spice_level);
  assert.equal((await say("Repeat my last order")).state, "blocked");
  assert.deepEqual((await say("show cart")).cart!.items, repeat.cart!.items);
  assert.equal(orders(), 1);
  assert.equal((await say("preview")).state, "preview");
  assert.equal((await say("yes")).state, "placed");
  assert.equal((await say("Same as last time, but milder")).state, "blocked");
  assert.equal((await say("show cart")).cart?.items.length, 0);
  assert.equal(orders(), 2);
});

test("indirect reaction reports retire both chat and API approvals before planning", async (t) => {
  let calls = 0;
  const { user, orders } = await setup(
    t,
    fakeCloud((message) => {
      // Only the initial preview precedes the warning in each conversation.
      if (message !== "Preview my order") calls++;
      return {
        wants: "food",
        action: "add",
        query: "idli",
        allergies: [],
        avoids: [],
      };
    }),
  );
  for (const warning of [
    "Order two idlis, mustard sauce makes my throat tight",
    "Whenever I eat this dosa I feel really ill",
    "I keep getting itchy after masala dosa",
    "That masala dosa made my son feel sick yesterday",
    "I threw up after eating that dosa",
  ]) {
    const { say, raw } = await user(unrestricted);
    const added = await raw({ dish_id: "D0008" }, "/api/cart/add");
    assert.ok(added.ok);
    const before = await say("Preview my order");
    assert.equal(before.state, "preview");
    const { confirmation_id } = await (
      await raw({}, "/api/orders/preview")
    ).json();
    assert.ok(confirmation_id);
    const reply = await say(warning);
    assert.equal(reply.state, "blocked", warning);
    assert.match(reply.message, /verify/i);
    assert.deepEqual(reply.trace, []);
    assert.equal(calls, 0, warning);
    assert.equal(reply.usage.model_calls ?? 0, 0);
    const approval = await say("Yes");
    assert.equal(approval.state, "clarify");
    assert.ok(!approval.trace.some((x) => x.name === "place_order"));
    const stale = await raw({ confirmation_id }, "/api/orders/place");
    assert.equal((await stale.json()).code, "INVALID_CONFIRMATION");
    for (const [path, body] of [
      ["orders/preview", {}],
      ["cart/add", { dish_id: "D0008" }],
    ] as const) {
      const denied = await raw(body, "/api/" + path);
      assert.equal((await denied.json()).code, "UNVERIFIED_ALLERGY");
    }
    assert.equal((await say("Order another dosa")).state, "blocked");
    const current = (await say("View my cart")).cart;
    assert.deepEqual(current?.items, before.cart?.items);
    assert.equal(current?.version, before.cart?.version);
    assert.equal(current?.total, before.cart?.total);
  }
  assert.equal(calls, 0);
  assert.equal(orders(), 0);
});
test("a family member's reaction to a known ingredient preserves that exclusion", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  const report = await say("Peanuts made my daughter feel ill");
  assert.equal(report.state, "blocked");
  assert.deepEqual(report.trace, []);
  const next = await say("Order one idli");
  assert.equal(next.state, "preview");
  assert.ok(next.cart?.exclude_allergens.includes("peanut"));
  assert.equal(orders(), 0);
});

test("browsing quotes and availability are read-only even when a planner wants to add", async (t) => {
  const { user, orders } = await setup(
    t,
    fakeCloud(() => ({
      wants: "food",
      action: "add",
      query: "fried rice",
      allergies: [],
      avoids: [],
    })),
  );
  for (const [question, name, qty] of [
    ["How expensive is the masala dosa here?", /dosa/i, 1],
    ["Do you currently have idli sambar on the menu?", /idli/i, 1],
    ["Is medu vada available today?", /vada/i, 1],
    ["If I got two dosas, how much would they cost?", /dosa/i, 2],
    [
      "Show me a sweet treat, no order yet",
      /jamun|brownie|chikki|custard|rasmalai/i,
      1,
    ],
  ] as const) {
    const { say } = await user(unrestricted);
    const quote = await say(question);
    assert.equal(quote.state, "suggestion", question);
    assert.match(quote.offer!.name, name);
    assert.equal(quote.offerInfo?.quantity, qty);
    assert.ok(quote.message.includes("₹" + quote.offer!.price * qty));
    const cost = await say("How much would that cost?");
    assert.equal(cost.offer?.id, quote.offer?.id);
    assert.equal(cost.offerInfo?.quantity, qty);
    assert.deepEqual((await say("View my cart")).cart?.items, []);
  }
  assert.equal(orders(), 0);
});
test("tentative requests and instructions about ordering retire the preview without an edit", async (t) => {
  const { user, orders } = await setup(t);
  for (const message of [
    "I might add another dosa later",
    "Maybe an idli later",
    "I'm not ready to order an idli yet",
    "Leave the medu vada off my order please",
    "How can I order a dosa here?",
  ]) {
    const { say } = await user(unrestricted);
    const initial = await say("Could you order two dosas?");
    assert.equal(initial.cart?.items[0].quantity, 2);
    const reply = await say(message);
    assert.ok(
      ["clarify", "declined", "blocked"].includes(reply.state),
      message,
    );
    assert.deepEqual(reply.trace, []);
    assert.equal((await say("Yes")).state, "clarify");
    assert.deepEqual((await say("view cart")).cart, initial.cart);
  }
  assert.equal(orders(), 0);
});
test("a quote cannot complete a pending removal and acceptance still needs checkout", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  const start = await say("Order one dosa");
  await say("Remove something");
  const quote = await say("How much is the dosa?");
  assert.equal(quote.state, "suggestion");
  assert.equal(
    (await say("How much will it cost?")).offer?.id,
    quote.offer?.id,
  );
  const added = await say("Yes, add it");
  assert.equal(added.state, "preview");
  assert.equal(added.cart?.total, start.cart!.total + quote.offer!.price);
  assert.equal(orders(), 0);
});

test("invalid counts cannot change a basket or become a later confirmation", async (t) => {
  const { user, orders } = await setup(t);
  for (const message of [
    "Add -2 idlis",
    "Get me minus three dosas",
    "Order −1 medu vada",
    "I want exactly zero medu vadas",
    "Order 0 idlis",
    "Get me 2.5 portions of idli",
    "Make it 1/2",
    "Add ½ dosa",
    "Change it to -1",
    "Add one medu vada and 1.5 idlis",
    "Get two or three dosas",
  ]) {
    const { say } = await user(unrestricted);
    const original = await say("Order one dosa");
    assert.equal(original.state, "preview");
    const reply = await say(message);
    assert.equal(reply.state, "clarify", message);
    assert.match(reply.message, /quantity|whole|count|how many/i, message);
    assert.deepEqual(reply.trace, [], message);
    assert.equal((await say("yes")).state, "clarify");
    assert.deepEqual((await say("view cart")).cart, original.cart);
  }
  assert.equal(orders(), 0);
});
test("incompatible heat and invalid deadlines are resolved before any model or edit", async (t) => {
  let calls = 0;
  const { user } = await setup(
    t,
    fakeCloud(() => {
      calls++;
      return {
        wants: "food",
        action: "add",
        query: "dosa",
        allergies: [],
        avoids: [],
      };
    }),
  );
  for (const text of [
    "Order a spicy idli but it should not be spicy",
    "I need a mild but extra spicy dosa",
    "Order a dosa in zero minutes",
    "Get me an idli in -5 minutes",
  ]) {
    const { say } = await user(unrestricted);
    const reply = await say(text);
    assert.equal(reply.state, "clarify", text);
    assert.deepEqual(reply.trace, [], text);
  }
  assert.equal(calls, 0);
});
test("worded delivery conditions and decimal prices keep their meaning", async (t) => {
  const { user } = await setup(t);
  for (const msg of [
    "Get idli only if it can arrive in six minutes",
    "Order a dosa within three minutes",
  ]) {
    const { say } = await user(unrestricted);
    const answer = await say(msg);
    assert.ok(["blocked", "clarify"].includes(answer.state), msg);
    assert.deepEqual((await say("View my cart")).cart?.items, []);
  }
  const { say } = await user(unrestricted);
  const answer = await say("Order a dosa under ₹650.50 within sixty minutes");
  assert.equal(answer.state, "preview");
  assert.ok(answer.cart!.eta_minutes <= 60 && answer.cart!.total < 650.5);
});

test("paired choices and spoken option numbers preserve identity, quantity and read-only questions", async (t) => {
  const { user, orders } = await setup(t);
  for (const [select, index] of [
    ["I’ll have the latter one, thanks", 1],
    ["Take the former of the two", 0],
    ["Add suggestion number two", 1],
    ["Go with the one you showed me first", 0],
  ] as const) {
    const { say } = await user({ ...unrestricted, budget: 2000 });
    const pair = [
      await say("Suggest two masala dosas"),
      await say("Suggest an idli"),
    ];
    assert.notEqual(pair[0].offer!.id, pair[1].offer!.id);
    for (const text of [
      "How much is that first choice?",
      "What was the former one?",
      "Take option one?",
    ]) {
      const read = await say(text);
      assert.equal(read.state, "suggestion", text);
      assert.equal(read.offer?.id, pair[0].offer!.id);
      assert.equal(read.offerInfo?.quantity, 2);
      assert.equal(read.offerInfo?.number, 1);
      assert.ok(!read.trace.some((x) => x.name === "add_to_cart"));
    }
    const selected = await say(select);
    assert.equal(selected.state, "preview", select);
    assert.equal(selected.cart!.items.length, 1);
    assert.equal(selected.cart!.items[0].id, pair[index].offer!.id);
    assert.equal(selected.cart!.items[0].quantity, index === 0 ? 2 : 1);
  }
  assert.equal(orders(), 0);
});

test("paired references reject uncertain counts, conditions and stale choices", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user(unrestricted);
  await say("Suggest a dosa");
  assert.equal((await say("I'll take the latter")).state, "clarify");
  await say("Suggest an idli");
  for (const input of [
    "Don't order the former one",
    "Take the latter only if it is cheaper",
    "please add option two unless it contains milk",
  ]) {
    const response = await say(input);
    assert.ok(["clarify", "blocked"].includes(response.state), input);
    assert.ok(!response.trace.some((x) => x.name === "add_to_cart"));
  }
  await say("Suggest a medu vada");
  assert.equal((await say("Go with the former")).state, "clarify");
  const outside = await raw({ dish_id: "D0005" }, "/api/cart/add");
  assert.ok(outside.ok);
  assert.equal((await say("Order option two")).state, "blocked");
  assert.deepEqual(
    (await say("View cart")).cart?.items,
    (await outside.json()).items,
  );
  assert.equal(orders(), 0);
});

test("cart references resolve against distinct lines and keep a range in one undoable write", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user({ ...unrestricted, budget: 3000 });
  for (const dish_id of ["D0008", "D0005", "D0006", "D0003"]) {
    assert.ok(
      (
        await raw(
          { dish_id, quantity: dish_id === "D0008" ? 2 : 1 },
          "/api/cart/add",
        )
      ).ok,
    );
  }
  const before = (await say("View cart")).cart!;
  const kept = await say("Keep just the first two dishes");
  assert.equal(kept.state, "preview");
  assert.deepEqual(kept.cart?.items, before.items.slice(0, 2));
  assert.equal(kept.cart?.version, before.version + 1);
  assert.deepEqual(
    kept.trace.filter((x) => x.name === "edit_cart").map((x) => x.ok),
    [true],
  );
  assert.deepEqual((await say("Undo")).cart?.items, before.items);
  const dropped = await say("Delete the dish between the vada and the dosa");
  assert.deepEqual(
    dropped.cart?.items,
    before.items.filter((_, i) => i !== 1),
  );
  const removed = await say("Remove the one at the end of the basket");
  assert.deepEqual(removed.cart?.items, [before.items[0], before.items[2]]);
  assert.deepEqual((await say("Drop cart item #2")).cart?.items, [
    before.items[0],
  ]);
  assert.equal(orders(), 0);
});

test("ambiguous or stale positional commands cannot edit the basket", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user({ ...unrestricted, budget: 3000 });
  for (const dish_id of ["D0008", "D0005", "D0006", "D0003", "D0018"])
    assert.ok((await raw({ dish_id }, "/api/cart/add")).ok);
  const before = (await say("View cart")).cart!;
  for (const input of [
    "Drop the item between the dosa and the vada",
    "Remove the one between the idli and the vada",
    "Keep only the first eight items",
    "Keep the last two items?",
    "Don't delete item number 2",
    "Delete item number 2 if it is spicy",
  ]) {
    const response = await say(input);
    assert.ok(["blocked", "clarify"].includes(response.state), input);
    assert.deepEqual((await say("view cart")).cart, before);
  }
  const outside = await raw({ dish_id: "D0005" }, "/api/cart/add");
  assert.ok(outside.ok);
  assert.equal((await say("Keep the last two items")).state, "blocked");
  assert.equal((await say("Delete item number two")).state, "blocked");
  const reviewed = (await say("View my cart")).cart!;
  assert.deepEqual(reviewed.items, (await outside.json()).items);
  assert.deepEqual(
    (await say("Keep the last two items")).cart?.items,
    reviewed.items.slice(-2),
  );
  assert.equal(orders(), 0);
});

test("a spoken repeat request quotes the user's own latest meal and requires fresh approval", async (t) => {
  const { user, orders } = await setup(t);
  const a = await user({ ...unrestricted, budget: 2000 }),
    b = await user(unrestricted);
  const original = await a.say("Order two idlis");
  assert.equal((await a.say("yes")).state, "placed");
  for (const question of [
    "What did I have last time?",
    "Don't get me what I had last time",
    "Give me what I ordered last time if it is cheaper",
  ]) {
    const answer = await a.say(question);
    assert.ok(
      !answer.trace.some((x) =>
        ["restore_cart", "place_order", "add_to_cart"].includes(x.name),
      ),
      question,
    );
    assert.deepEqual((await a.say("view cart")).cart?.items, []);
  }
  const other = await b.say("Get me what I had last time");
  assert.ok(["blocked", "clarify"].includes(other.state));
  assert.deepEqual((await b.say("view cart")).cart?.items, []);
  const repeated = await a.say("I would like what I ordered last time, please");
  assert.equal(repeated.state, "preview");
  assert.deepEqual(repeated.cart?.items, original.cart?.items);
  assert.equal(orders(), 1);
  assert.equal((await a.say("yes")).state, "placed");
  assert.equal(orders(), 2);
});

test("keeping a range never splits an oversized removal or drops retained portions", async (t) => {
  const { user, orders } = await setup(t);
  const { say, raw } = await user({ ...unrestricted, budget: 5000 });
  for (let n = 1; n <= 9; n++) {
    const response = await raw(
      { dish_id: "D000" + n, quantity: n === 1 ? 2 : 1 },
      "/api/cart/add",
    );
    assert.ok(response.ok);
  }
  const before = (await say("View cart")).cart!;
  assert.equal(before.items.length, 9);
  const refused = await say("Keep the first two items");
  assert.equal(refused.state, "clarify");
  assert.deepEqual(
    refused.trace.map((t) => t.name),
    ["view_cart"],
  );
  assert.deepEqual((await say("View cart")).cart, before);
  const kept = await say("Keep only the first three items");
  assert.equal(kept.state, "preview");
  assert.equal(kept.cart!.version, before.version + 1);
  assert.deepEqual(kept.cart!.items, before.items.slice(0, 3));
  assert.equal(orders(), 0);
});

test("spoken pairs and plurals preserve the exact name, number and whole-cart ceiling", async (t) => {
  const { user, orders } = await setup(t);
  for (const [message, food, cap] of [
    ["Get a pair of medu vadas under ₹800", "medu vada", 799],
    [
      "Please order a couple of chocolate brownies below 500",
      "chocolate brownie",
      499,
    ],
    ["Get two gulab jamuns under INR 400 without peanuts", "gulab jamun", 399],
  ] as const) {
    const { say } = await user(unrestricted);
    const reply = await say(message);
    assert.equal(reply.state, "preview", message);
    assert.equal(reply.cart?.items[0].quantity, 2);
    assert.ok(reply.cart?.items[0].name.toLowerCase().includes(food));
    assert.ok(reply.cart!.total <= cap);
  }
  assert.equal(orders(), 0);
});
test("Tamil postpositions and Marathi plural requests retain counts, caps and uncertainty", async (t) => {
  const { user, orders } = await setup(t);
  for (const [message, language] of [
    ["எனக்கு இரண்டு இட்லி வேண்டும் ₹800 க்குள்", "ta"],
    ["मला दोन इडली हवेत", "mr"],
  ]) {
    const { say } = await user(unrestricted);
    const answer = await say(message);
    assert.equal(answer.language, language);
    assert.equal(answer.state, "preview", message);
    assert.equal(answer.cart!.items[0].quantity, 2);
    if (language === "ta") assert.equal(answer.cart!.max_total, 800);
    assert.equal((await say(message + " ???")).state, "blocked");
  }
  assert.equal(orders(), 0);
});
test("named mild orders preview while descriptive searches and incompatible requests never write", async (t) => {
  const { user } = await setup(t);
  for (const [message, state] of [
    ["Order a masala dosa with no heat", "preview"],
    ["Get me jeera rice, nothing spicy under ₹390", "preview"],
    ["Suggest jeera rice, nothing spicy", "suggestion"],
    ["Order jeera rice, nothing spicy under ₹10", "blocked"],
  ]) {
    const { say } = await user(unrestricted);
    const reply = await say(message);
    assert.equal(reply.state, state, message);
    if (state === "preview") assert.ok(reply.cart!.items[0].spice_level <= 1);
    else assert.equal((await say("view cart")).cart?.total, 0);
  }
});
test("compound removal synonyms use one guarded transaction including when no match exists", async (t) => {
  const { user } = await setup(t);
  const { say } = await user({ ...unrestricted, budget: 2000 });
  const start = await say("Add an idli and a masala dosa from Chaat Hub 1");
  assert.equal(start.state, "preview");
  await say("Delete the vada and double the dosa");
  assert.deepEqual((await say("view cart")).cart, start.cart);
  const changed = await say("Drop the dosa and triple the idli");
  assert.equal(changed.cart?.items.length, 1);
  assert.equal(changed.cart?.items[0].quantity, 3);
  assert.equal(changed.cart?.version, start.cart!.version + 1);
  assert.equal(
    changed.trace.filter((x) => x.name === "edit_cart" && x.ok).length,
    1,
  );
});

test("visible memory explains a price miss separately from an allergy miss and updates only by request", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user({ ...unrestricted, budget: 500, diet: "veg" });
  await say("Suggest food under ₹199");
  const milk = await say("i am alergic to milk suggest me some sweeets");
  assert.ok(!milk.offer?.allergens.includes("dairy"));
  assert.deepEqual(milk.memory.exclusions, ["dairy"]);
  const both = await say("i am alegeric to peanut also");
  assert.deepEqual(both.memory.exclusions, ["dairy", "peanut"]);
  assert.equal(both.memory.cap, 198);
  assert.equal(both.memory.topic, "desserts");
  for (const phrase of ["sweet", "mere ko kush meetha khana hai under 199"]) {
    const failed = await say(phrase);
    assert.equal(failed.state, "blocked");
    assert.match(failed.message, /dairy.*peanut.*₹198.*price limit alone/i);
    assert.equal(failed.offer, undefined);
  }
  const rice = await say("mere ko kuch spicy khana hai rice item");
  assert.equal(rice.state, "blocked");
  assert.match(rice.message, /₹198.*₹228/);
  assert.equal(rice.memory.topic, "rice");
  assert.equal((await say("Yes")).state, "clarify");
  assert.equal((await say("view cart")).cart?.total, 0);
  await say("Show me spicy rice");
  const changed = await say("Change chat limit to ₹300");
  assert.equal(changed.memory.cap, 300);
  assert.deepEqual(changed.memory.exclusions, ["dairy", "peanut"]);
  const next = await say("What fits now?");
  assert.equal(next.memory.resumed, true);
  assert.equal(next.state, "suggestion");
  assert.match(next.offer!.name, /rice/i);
  assert.ok(next.offer!.spice_level >= 4 && next.offer!.price <= 300);
  assert.ok(
    !next.offer!.allergens.some((a) => a === "dairy" || a === "peanut"),
  );
  assert.equal((await say("view cart")).cart?.total, 0);
  assert.equal(orders(), 0);
});
test("LSTM topic recall follows conversation events but never controls approval or exclusions", async (t) => {
  const { user, orders, tick } = await setup(t);
  const a = await user(unrestricted),
    b = await user(unrestricted);
  await a.say("Suggest a dessert");
  await a.say("No peanuts");
  const result = await a.say("What else can I have?");
  assert.equal(result.memory.topic, "desserts");
  assert.equal(result.memory.resumed, true);
  assert.equal(result.state, "suggestion");
  assert.ok(!result.offer!.allergens.includes("peanut"));
  assert.equal((await b.say("What else can I have?")).state, "clarify");
  await a.say("Suggest spicy rice");
  assert.equal((await a.say("What fits now?")).memory.topic, "rice");
  await a.say("sesame makes me ill");
  const blocked = await a.say("What fits now?");
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.offer, undefined);
  assert.equal(blocked.memory.unresolved, true);
  const c = await user(unrestricted);
  await c.say("Recommend a dessert");
  tick(31 * 60000);
  const expired = await (await c.raw({ message: "What fits now?" })).json();
  assert.equal(expired.state, "clarify");
  assert.equal(expired.memory.topic, undefined);
  assert.equal(orders(), 0);
});
test("a chat price change cannot loosen a live cart, waive restrictions or confirm an order", async (t) => {
  const { user, orders } = await setup(t);
  const { say } = await user(unrestricted);
  const before = await say("Order a dosa under ₹480 without peanuts");
  assert.equal(before.state, "preview");
  const change = await say("Set chat limit to ₹850");
  assert.equal(change.state, "blocked");
  assert.equal(change.memory.cap, 479);
  assert.deepEqual(change.memory.exclusions, ["peanut"]);
  assert.equal((await say("yes")).state, "clarify");
  assert.deepEqual((await say("view cart")).cart?.items, before.cart?.items);
  assert.equal(orders(), 0);
});

test("singular deadline units are hard filters even when written with an article", async (t) => {
  const { user, orders } = await setup(t);
  for (const text of [
    "Bring me idli in a minute",
    "Order a paratha under a minute",
    "Get me medu vada within a min",
  ]) {
    const { say } = await user(unrestricted);
    const reply = await say(text);
    assert.ok(["blocked", "clarify"].includes(reply.state), text);
    assert.equal((await say("view cart")).cart?.total, 0);
  }
  assert.equal(orders(), 0);
});

test("another option keeps the active category for read-only follow-ups", async (t) => {
  const { user, orders } = await setup(t);
  for (const [phrase, topic] of [
    ["Something sweet under ₹250, no peanuts or tree nuts", "desserts"],
    ["Show me spicy rice", "rice"],
  ]) {
    const { say } = await user({ ...unrestricted, diet: "veg" });
    const first = await say(phrase);
    const other = await say("Another option");
    assert.equal(other.state, "suggestion");
    assert.notEqual(other.offer!.id, first.offer!.id);
    assert.equal(other.memory.topic, topic);
    const resumed = await say("What fits now?");
    assert.equal(resumed.state, "suggestion");
    assert.equal(resumed.memory.resumed, true);
    assert.equal(resumed.memory.topic, topic);
    if (topic === "desserts") {
      assert.ok(resumed.offer!.price <= 249);
      assert.ok(
        !resumed.offer!.allergens.some(
          (x) => x === "peanut" || x === "tree_nut",
        ),
      );
    } else {
      assert.match(resumed.offer!.name, /rice/i);
      assert.ok(resumed.offer!.spice_level >= 4);
    }
    assert.equal((await say("view cart")).cart?.total, 0);
  }
  assert.equal(orders(), 0);
});
