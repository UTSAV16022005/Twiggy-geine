import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";
import { configurePlanner } from "../src/agent/provider.ts";
import { getRestaurant } from "../src/catalogue.ts";

const planner = await configurePlanner(process.env);
if (!planner)
  throw new Error(
    "Configure Gemini, Groq or OpenAI, or run npm run test:qwen after model:setup.",
  );
const db = new Store(":memory:");
const server = createApp(db, undefined, planner).listen(0, "127.0.0.1");
try {
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  let token = "",
    reply_to;
  async function post(route, body) {
    const response = await fetch(base + route, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function turn(message) {
    const result = await post("chat", { message, reply_to });
    reply_to = result.turn_id;
    console.log(
      result.state,
      result.usage,
      result.trace.map((t) => t.name).join(" → "),
    );
    return result;
  }
  ({ token } = await post("eval/token", {
    diet: "veg",
    city: "Bengaluru",
    budget: 500,
    allergens: ["peanut"],
  }));
  const recommendation = await turn(
    "Suggest something sweet for my sweet tooth under ₹400",
  );
  assert.ok(
    !["local", "local-fallback", "rules-fallback"].includes(
      recommendation.usage.model,
    ),
    "The live model did not return a valid plan.",
  );
  assert.equal(recommendation.state, "suggestion");
  assert.equal(
    getRestaurant(recommendation.offer.restaurant_id).cuisine,
    "Desserts",
  );
  assert.ok(
    recommendation.offer.price < 400 &&
      !recommendation.offer.allergens.includes("peanut"),
  );
  assert.equal((await post("cart", {})).items.length, 0);
  const preview = await turn("yes");
  assert.equal(preview.state, "preview");
  assert.equal(preview.cart.items[0].id, recommendation.offer.id);
  assert.equal(preview.cart.max_total, 399);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 0);
  assert.equal((await turn("yes")).state, "placed");
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 1);
  if (process.env.LOCAL_MODEL === "qwen") {
    const snack = await turn("I feel like a roadside snack");
    assert.equal(snack.usage.model, "Qwen2.5-0.5B");
    assert.ok(snack.usage.input_tokens > 0 && snack.usage.output_tokens > 0);
    assert.equal(snack.state, "suggestion");
    assert.equal(
      getRestaurant(snack.offer.restaurant_id).cuisine,
      "Street Food",
    );
    assert.equal((await turn("no")).state, "declined");
    assert.equal((await post("cart", {})).items.length, 0);
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 1);
  }
  console.log(
    "Live recommendation, cart preview and simulated checkout passed.",
  );
} finally {
  server.close();
  server.closeAllConnections();
  db.close();
}
