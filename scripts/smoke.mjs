import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const port = Number(process.env.TWIGGY_PORT ?? 3000);
assert.ok(
  Number.isInteger(port) && port > 0 && port <= 65535,
  "Invalid TWIGGY_PORT",
);
const base = "http://127.0.0.1:" + port;
async function get(path, body, token) {
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(response.ok, path + " returned HTTP " + response.status);
  if (response.status !== 204) return response.json();
}
assert.equal((await get("/health")).status, "ok");
assert.equal((await get("/ready")).status, "ready");
assert.equal(
  (await fetch(base + "/mcp", { method: "POST", redirect: "error" })).status,
  401,
);
const { token } = await get("/api/eval/token", {
  city: "Bengaluru",
  diet: "veg",
  allergens: ["peanut"],
  budget: 500,
});
const client = new Client({ name: "twiggy-readiness", version: "1.0.0" });
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
      requestInit: {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
      },
    }),
  );
  const { tools } = await client.listTools();
  for (const name of [
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "edit_cart",
    "restore_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
    "get_usual",
    "recommend_dishes",
  ]) {
    const t = tools.find((t) => t.name === name);
    assert.ok(t?.inputSchema && t?.outputSchema, "Missing typed tool " + name);
  }
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, "Tool failed: " + name);
    return result.structuredContent;
  };
  const search = await call("search_restaurants", {
    max_price: 299,
    max_eta_minutes: 30,
    min_spice: 4,
  });
  const offer = search.restaurants[0]?.matching_dishes[0];
  assert.ok(
    offer &&
      offer.veg_type === "veg" &&
      !offer.allergens.includes("peanut") &&
      offer.price < 300 &&
      offer.eta_minutes <= 30 &&
      offer.spice_level >= 4,
  );
  await call("add_to_cart", { dish_id: offer.id, max_total: 299 });
  const preview = await call("preview_order");
  assert.equal(preview.total, offer.price);
  assert.ok(preview.confirmation_id);
  assert.deepEqual(await get("/api/orders", undefined, token), []);
  await call("clear_cart");
  const old = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id: preview.confirmation_id },
  });
  assert.ok(old.isError, "Invalidated preview was accepted");
  assert.deepEqual(await get("/api/orders", undefined, token), []);
  console.log(
    "Ready on " +
      base +
      " · " +
      tools.length +
      " MCP tools · auth, filtered search and preview invalidation passed · no orders placed.",
  );
} finally {
  await client.close();
  await get("/api/auth/logout", {}, token);
}
