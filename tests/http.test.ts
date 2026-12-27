import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";
import * as schema from "../src/contracts.ts";

const profile = {
  diet: "veg",
  allergens: ["peanut"],
  city: "Bengaluru",
  budget: 500,
};

async function setup(t: TestContext) {
  let now = Date.now();
  const store = new Store(":memory:", () => now);
  const server = createApp(store).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()));
    server.close();
    server.closeAllConnections();
    store.close();
  });
  async function request(
    path: string,
    body: unknown = {},
    token = "",
    method = "POST",
  ) {
    return fetch(url + path, {
      method,
      body: method === "GET" ? undefined : JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
    });
  }
  async function issue(p: unknown = profile): Promise<string> {
    const res = await request("/api/eval/token", p);
    assert.equal(res.status, 200);
    return (await res.json()).token;
  }
  async function client(token: string) {
    const c = new Client({ name: "twiggy-tests", version: "1.0.0" });
    clients.push(c);
    await c.connect(
      new StreamableHTTPClientTransport(new URL(url + "/mcp"), {
        requestInit: { headers: { Authorization: "Bearer " + token } },
      }),
    );
    await c.listTools();
    return c;
  }
  return {
    request,
    issue,
    client,
    store,
    url,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

test("group guest sees only a compatible menu and cannot approve, exceed a cap or replay a write", async (t) => {
  const { url, issue, request } = await setup(t);
  const token = await issue({
    ...profile,
    address: "Private Home",
    budget: 1000,
  });
  assert.equal((await request("/api/group", {}, token)).status, 409);
  await request("/api/cart/add", { dish_id: "D0001", max_total: 700 }, token);
  const { confirmation_id } = await (
    await request("/api/orders/preview", {}, token)
  ).json();
  const { key } = await (await request("/api/group", {}, token)).json();
  assert.equal((await request("/api/cart", {}, key)).status, 401);
  assert.equal(
    (await request("/api/orders/place", { confirmation_id }, key)).status,
    401,
  );
  const group = (path: string, body: object = {}) =>
    fetch(url + "/api/group/" + path, {
      method: "POST",
      headers: { "x-group-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const menu = await (await group("menu")).json();
  assert.doesNotMatch(
    JSON.stringify(menu),
    /Private Home|user_id|confirmation|address|budget|sharing_until|exclude_allergens/,
  );
  assert.ok(
    menu.dishes.every(
      (d: typeof schema.dish._output) =>
        d.veg_type === "veg" && !d.allergens.includes("peanut"),
    ),
  );
  const add = (dish_id: string, version = menu.version) =>
    group("add", { dish_id, version });
  for (const id of ["D0002", "D0010", "D0100"])
    assert.equal((await add(id)).status, 409);
  assert.equal(
    (
      await group("add", {
        dish_id: "D0001",
        version: menu.version,
        quantity: 50,
      })
    ).status,
    400,
  );
  const results = await Promise.all([add("D0001"), add("D0001")]);
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await add("D0001", menu.version + 1)).status, 409);
  assert.equal(
    (await request("/api/orders/place", { confirmation_id }, token)).status,
    409,
  );
  const cart = await (await request("/api/cart", {}, token)).json();
  assert.equal(cart.total, 686);
  const next = await (await request("/api/orders/preview", {}, token)).json();
  assert.equal(
    (
      await request(
        "/api/orders/place",
        { confirmation_id: next.confirmation_id },
        token,
      )
    ).status,
    200,
  );
  assert.equal((await group("menu")).status, 410);
});
test("group invitations expire and close on rotation, revocation, clear, logout and profile changes", async (t) => {
  const { request, url, issue, tick } = await setup(t);
  const token = await issue();
  const invite = async () =>
    (await (await request("/api/group", {}, token)).json()).key;
  const status = async (key: string) =>
    (
      await fetch(url + "/api/group/menu", {
        method: "POST",
        headers: { "x-group-key": key },
      })
    ).status;
  const start = () => request("/api/cart/add", { dish_id: "D0001" }, token);
  await start();
  const first = await invite();
  const second = await invite();
  assert.equal(await status(first), 410);
  assert.equal(await status(second), 200);
  tick(1800000);
  assert.equal(await status(second), 410);
  for (const [path, method, body] of [
    ["/api/group", "DELETE", {}],
    ["/api/profile", "PUT", profile],
    ["/api/cart/clear", "POST", {}],
    ["/api/auth/logout", "POST", {}],
  ] as const) {
    await start();
    const key = await invite();
    assert.equal(await status(key), 200);
    assert.ok((await request(path, body, token, method)).ok);
    assert.equal(await status(key), 410);
  }
});
test("readiness reports database availability without exposing internals", async (t) => {
  const { url, store } = await setup(t);
  const response = await fetch(url + "/ready");
  assert.deepEqual(await response.json(), { status: "ready" });
  store.db.exec("ALTER TABLE users RENAME TO missing_users");
  const unavailable = await fetch(url + "/ready");
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: "unavailable" });
});
test("each token has its own profile and expires after 24 hours", async (t) => {
  const { request, issue, tick, url } = await setup(t);
  const token = await issue();
  assert.notEqual(token, await issue());
  assert.equal((await request("/mcp")).status, 401);
  assert.equal((await request("/mcp", {}, "invalid")).status, 401);
  assert.equal(
    (await request("/api/eval/token", { ...profile, allergens: ["unknown"] }))
      .status,
    400,
  );
  assert.equal(
    (
      await fetch(url + "/health", {
        headers: { Origin: "https://example.org" },
      })
    ).status,
    403,
  );
  assert.deepEqual(
    await (await request("/api/profile", {}, token, "GET")).json(),
    profile,
  );
  tick(86400000);
  assert.equal((await request("/api/profile", {}, token, "GET")).status, 401);
});

test("two signed-in sessions share a cart but only the reviewing session can confirm either step", async (t) => {
  const { request } = await setup(t);
  const credentials = {
    email: "two-sessions@example.org",
    password: "sample passphrase",
  };
  const first = (
    await (
      await request("/api/auth/signup", { ...credentials, profile })
    ).json()
  ).token;
  const other = (await (await request("/api/auth/login", credentials)).json())
    .token;
  const add = await request(
    "/api/cart/add",
    { dish_id: "D0001", quantity: 2 },
    first,
  );
  assert.ok(add.ok);
  assert.equal(
    (await (await request("/api/cart", {}, other)).json()).total,
    686,
  );
  const preview = await (
    await request("/api/orders/preview", {}, first)
  ).json();
  const place = (token: string, confirmation_id: string) =>
    request("/api/orders/place", { confirmation_id }, token);
  assert.equal((await place(other, preview.confirmation_id)).status, 409);
  const extra = await (await place(first, preview.confirmation_id)).json();
  assert.equal(extra.status, "CONFIRM_AGAIN");
  assert.equal((await place(other, extra.confirmation_id)).status, 409);
  assert.equal((await request("/api/auth/logout", {}, first)).status, 204);
  assert.equal((await place(first, extra.confirmation_id)).status, 401);
  assert.equal((await place(other, extra.confirmation_id)).status, 409);
  assert.deepEqual(
    await (await request("/api/orders", {}, other, "GET")).json(),
    [],
  );
});
test("signup, login, profile update and bearer revocation", async (t) => {
  const { request } = await setup(t);
  const creds = { email: "test@example.org", password: "test passphrase" };
  const signup = await request("/api/auth/signup", { ...creds, profile });
  assert.equal(signup.status, 201);
  assert.equal(
    (
      await request("/api/auth/login", {
        ...creds,
        password: "incorrect phrase",
      })
    ).status,
    401,
  );
  const { token } = await (await request("/api/auth/login", creds)).json();
  assert.ok(token);
  const updated = {
    ...profile,
    address: "Home",
    coordinates: { lat: 13, lng: 77 },
  };
  assert.equal(
    (await request("/api/profile", updated, token, "PUT")).status,
    200,
  );
  assert.deepEqual(
    await (await request("/api/profile", {}, token, "GET")).json(),
    updated,
  );
  assert.equal((await request("/api/auth/logout", {}, token)).status, 204);
  assert.equal((await request("/api/cart", {}, token)).status, 401);
});

test("SDK discovers schemas and orders through authenticated Streamable HTTP", async (t) => {
  const { client, issue } = await setup(t);
  const c = await client(await issue());
  const { tools } = await c.listTools();
  for (const name of [
    "search_restaurants",
    "get_usual",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
  ]) {
    const tool = tools.find((x) => x.name === name);
    assert.ok(tool?.inputSchema && tool.outputSchema, name);
  }
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await c.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent;
  };
  const search = schema.results.parse(
    await call("search_restaurants", {
      min_spice: 4,
      max_price: 299,
      max_eta_minutes: 30,
    }),
  );
  assert.ok(search.restaurants.length);
  for (const r of search.restaurants) {
    assert.ok(r.is_open && r.city === "Bengaluru");
    for (const d of r.matching_dishes)
      assert.ok(
        d.veg_type === "veg" &&
          !d.allergens.includes("peanut") &&
          d.price < 300 &&
          d.eta_minutes <= 30 &&
          d.spice_level >= 4,
      );
  }
  const restaurant = search.restaurants[0];
  const menu = schema.menu.parse(
    await call("get_menu", { restaurant_id: restaurant.id }),
  );
  const dish = restaurant.matching_dishes[0];
  assert.ok(menu.dishes.some((d) => d.id === dish.id));
  const added = schema.cart.parse(
    await call("add_to_cart", { dish_id: dish.id, max_total: 299 }),
  );
  assert.equal(added.total, dish.price);
  assert.deepEqual(await call("view_cart"), added);
  const preview = schema.preview.parse(await call("preview_order"));
  const placed = schema.placed.parse(
    await call("place_order", { confirmation_id: preview.confirmation_id }),
  );
  assert.equal(placed.status, "PLACED");
  const args = { order_id: placed.order_id };
  assert.equal(
    schema.order.parse(await call("track_order", args)).status,
    "PLACED",
  );
  assert.equal(
    schema.order.parse(await call("cancel_order", args)).status,
    "CANCELLED",
  );
  assert.equal(schema.cart.parse(await call("view_cart")).items.length, 0);
});

test("MCP rejects missing confirmation, forged identity, invalid quantities and unsafe items", async (t) => {
  const { client, issue } = await setup(t);
  const c = await client(await issue());
  for (const args of [
    { dish_id: "D0001", user_id: "other" },
    { dish_id: "D0010" },
    { dish_id: "D0002" },
    { dish_id: "D0001", quantity: -1 },
  ]) {
    assert.equal(
      (await c.callTool({ name: "add_to_cart", arguments: args })).isError,
      true,
    );
  }
  for (const args of [{}, { confirmation_id: "unknown" }]) {
    assert.equal(
      (await c.callTool({ name: "place_order", arguments: args })).isError,
      true,
    );
  }
  assert.equal(
    schema.cart.parse(
      (await c.callTool({ name: "view_cart", arguments: {} }))
        .structuredContent,
    ).total,
    0,
  );
});

test("preview and order ownership survive cross-user requests and concurrent checkout", async (t) => {
  const { request, issue, store } = await setup(t);
  const a = await issue(),
    b = await issue();
  await request("/api/cart/add", { dish_id: "D0001" }, a);
  assert.equal((await (await request("/api/cart", {}, b)).json()).total, 0);
  const { confirmation_id } = await (
    await request("/api/orders/preview", {}, a)
  ).json();
  const place = (token: string) =>
    request("/api/orders/place", { confirmation_id }, token);
  assert.equal((await place(b)).status, 409);
  const both = await Promise.all([place(a), place(a)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const { order_id } = await both.find((r) => r.ok)!.json();
  assert.equal(
    store.db.prepare("SELECT COUNT(*) AS n FROM orders").get()!.n,
    1,
  );
  for (const path of ["track", "cancel"])
    assert.equal(
      (await request("/api/orders/" + path, { order_id }, b)).status,
      404,
    );
});

test("MCP and commerce routes share the same state, including cart corrections", async (t) => {
  const { client, issue, request } = await setup(t);
  const token = await issue();
  const c = await client(token);
  await request("/api/cart/add", { dish_id: "D0001" }, token);
  const edit = await c.callTool({
    name: "update_cart_item",
    arguments: { dish_id: "D0001", quantity: 2 },
  });
  assert.equal(schema.cart.parse(edit.structuredContent).total, 686);
  const swapped = await c.callTool({
    name: "swap_cart_item",
    arguments: { dish_id: "D0001", replacement_id: "D0005" },
  });
  assert.equal(schema.cart.parse(swapped.structuredContent).total, 572);
  const removed = await c.callTool({
    name: "update_cart_item",
    arguments: { dish_id: "D0005", quantity: 0 },
  });
  assert.equal(schema.cart.parse(removed.structuredContent).items.length, 0);
  await request("/api/cart/add", { dish_id: "D0001" }, token);
  await c.callTool({ name: "clear_cart", arguments: {} });
  assert.equal((await (await request("/api/cart", {}, token)).json()).total, 0);
});

test("live status stream requires ownership, updates on change and closes on delivery", async (t) => {
  const { request, issue, tick } = await setup(t);
  const token = await issue();
  await request("/api/cart/add", { dish_id: "D0001" }, token);
  const { confirmation_id } = await (
    await request("/api/orders/preview", {}, token)
  ).json();
  const { order_id } = await (
    await request("/api/orders/place", { confirmation_id }, token)
  ).json();
  const path = "/api/orders/" + order_id + "/events";
  assert.equal((await request(path, {}, await issue(), "GET")).status, 404);
  const response = await request(path, {}, token, "GET");
  assert.match(
    response.headers.get("content-type") ?? "",
    /text\/event-stream/,
  );
  const stream = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  assert.match((await stream.read()).value!, /PLACED/);
  tick(120000);
  assert.match((await stream.read()).value!, /DELIVERED/);
  assert.equal((await stream.read()).done, true);
});

test("eval token ignores extra metadata keys while profile updates stay strict", async (t) => {
  const { request } = await setup(t);
  const res = await request("/api/eval/token", {
    ...profile,
    name: "Automated Runner",
    case_id: 7,
  });
  assert.equal(res.status, 200);
  const { token } = await res.json();
  assert.ok(typeof token === "string" && token.length > 0);
  const stored = await (await request("/api/profile", {}, token, "GET")).json();
  assert.deepEqual(stored, profile);
  const badUpdate = await request(
    "/api/profile",
    { ...profile, extra: true },
    token,
    "PUT",
  );
  assert.equal(badUpdate.status, 400);
});

test("chat exclusions protect MCP, REST and group additions without changing the profile", async (t) => {
  const { issue, request, client, url } = await setup(t);
  const p = { ...profile, allergens: [] };
  const token = await issue(p);
  const c = await client(token);
  const add = () =>
    c.callTool({ name: "add_to_cart", arguments: { dish_id: "D0015" } });
  const chat = (message: string) => request("/api/chat", { message }, token);
  await chat("I am allergic to peanuts");
  assert.ok((await add()).isError);
  assert.equal(
    (await request("/api/cart/add", { dish_id: "D0015" }, token)).status,
    409,
  );
  const menu = await (
    await request("/api/menu", { restaurant_id: "R001" }, token)
  ).json();
  assert.ok(menu.dishes.length > 0);
  assert.ok(
    !menu.dishes.some((d: schema.Dish) => d.allergens.includes("peanut")),
  );
  assert.deepEqual(
    await (await request("/api/profile", {}, token, "GET")).json(),
    p,
  );
  assert.ok(
    (await request("/api/cart/add", { dish_id: "D0015" }, await issue(p))).ok,
  );
  assert.ok((await request("/api/cart/add", { dish_id: "D0001" }, token)).ok);
  const { key } = await (await request("/api/group", {}, token)).json();
  const cart = await (await request("/api/cart", {}, token)).json();
  assert.deepEqual(cart.exclude_allergens, ["peanut"]);
  const guest = await fetch(url + "/api/group/add", {
    method: "POST",
    headers: { "x-group-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ dish_id: "D0015", version: cart.version }),
  });
  assert.equal(guest.status, 409);
  await request("/api/chat", {}, token, "DELETE");
  assert.ok((await add()).isError, "the existing cart retains its exclusions");
  await request("/api/cart/clear", {}, token);
  assert.ok(!(await add()).isError);
});

test("a new allergy revokes earlier checkout even from another login and an existing invitation", async (t) => {
  const { request, url } = await setup(t);
  const credentials = {
    email: "guard-test@example.org",
    password: "test-only-password",
  };
  const { token } = await (
    await request("/api/auth/signup", {
      ...credentials,
      profile: { ...profile, allergens: [] },
    })
  ).json();
  const { token: other } = await (
    await request("/api/auth/login", credentials)
  ).json();
  const id = { dish_id: "D0015" };
  assert.ok((await request("/api/cart/add", id, other)).ok);
  const { key } = await (await request("/api/group", {}, other)).json();
  const preview = await (
    await request("/api/orders/preview", {}, other)
  ).json();
  assert.ok(preview.confirmation_id);
  await request("/api/chat", { message: "I have a peanut allergy" }, token);
  const stale = await request(
    "/api/orders/place",
    { confirmation_id: preview.confirmation_id },
    other,
  );
  assert.equal((await stale.json()).code, "INVALID_CONFIRMATION");
  assert.equal((await request("/api/orders/preview", {}, other)).status, 409);
  assert.equal(
    (
      await fetch(url + "/api/group/add", {
        method: "POST",
        headers: { "x-group-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ ...id, version: preview.version }),
      })
    ).status,
    409,
  );
  assert.ok((await request("/api/cart", {}, other)).ok);
  assert.ok((await request("/api/cart/clear", {}, other)).ok);
  assert.equal((await request("/api/cart/add", id, other)).status, 409);
  assert.deepEqual(
    await (await request("/api/orders", {}, other, "GET")).json(),
    [],
  );
});

test("an unverified allergy in a mixed list blocks writes until discarded", async (t) => {
  const { issue, request } = await setup(t);
  const token = await issue({ ...profile, allergens: [] });
  const chat = (message: string) => request("/api/chat", { message }, token);
  const add = () => request("/api/cart/add", { dish_id: "D0001" }, token);
  const result = await (await chat("I have a sesame and dairy allergy")).json();
  assert.equal(result.state, "blocked");
  assert.equal((await (await add()).json()).code, "UNVERIFIED_ALLERGY");
  await chat("clear cart");
  assert.equal((await add()).status, 200);
});

test("temporary constraints expire, saved profiles persist and an order cap applies across clients", async (t) => {
  const { issue, request, tick } = await setup(t);
  const token = await issue({ ...profile, budget: 1000 });
  const add = (dish_id: string) => request("/api/cart/add", { dish_id }, token);
  await request("/api/chat", { message: "My total must be 300" }, token);
  assert.equal((await (await add("D0001")).json()).code, "TOTAL_LIMIT");
  tick(30 * 60000);
  assert.equal((await (await add("D0015")).json()).code, "ALLERGEN_CONFLICT");
  assert.ok((await add("D0001")).ok);
});

test("changing the map pin refreshes ETA, invalidates approval and keeps order endpoints private and stable", async (t) => {
  const { issue, request, store } = await setup(t);
  const owner = await issue(),
    other = await issue();
  const pin = { lat: 13.04221, lng: 77.61355 };
  const add = await (
    await request("/api/cart/add", { dish_id: "D0001" }, owner)
  ).json();
  const preview = async () =>
    (await request("/api/orders/preview", {}, owner)).json();
  const place = (confirmation_id: string) =>
    request("/api/orders/place", { confirmation_id }, owner);
  const first = await preview();
  const edit = (coordinates: typeof pin) =>
    request("/api/profile", { ...profile, coordinates }, owner, "PUT");
  assert.equal((await edit({ lat: 95, lng: 77 })).status, 400);
  assert.equal((await edit(pin)).status, 200);
  assert.equal((await place(first.confirmation_id)).status, 409);
  const next = await preview();
  assert.ok(next.eta_minutes < add.eta_minutes);
  assert.equal(next.eta_minutes, next.items[0].prep_minutes);
  const { order_id } = await (await place(next.confirmation_id)).json();
  assert.ok(order_id);
  await edit({ lat: 12.96, lng: 77.6 });
  const orders = async (token: string) =>
    (await request("/api/orders", {}, token, "GET")).json();
  const [order] = await orders(owner);
  assert.deepEqual(order.route.destination, pin);
  assert.equal(order.route.restaurant.lat, pin.lat);
  assert.equal(order.route.pinned, true);
  assert.deepEqual(await orders(other), []);
  const track = await (
    await request("/api/orders/track", { order_id }, owner)
  ).json();
  assert.ok(!("route" in track));
  const { route, ...old } = order;
  assert.ok(route);
  store.db
    .prepare("UPDATE orders SET snapshot=? WHERE id=?")
    .run(JSON.stringify(old), order_id);
  assert.equal((await orders(owner))[0].route, undefined);
});

async function groupFixture(t: TestContext) {
  const { url, request, issue } = await setup(t);
  const owner = await issue({
    ...profile,
    budget: 5000,
    address: "Private drop-off",
    allergens: [],
  });
  await request("/api/cart/add", { dish_id: "D0001" }, owner);
  const rotate = async () =>
    (await (await request("/api/group", {}, owner)).json()).key as string;
  const key = await rotate();
  const guest = async (
    member: string,
    path = "menu",
    body: object = {},
    link = key,
  ) =>
    fetch(url + "/api/group/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-group-key": link,
        "x-member-key": member.repeat(64),
      },
      body: JSON.stringify(body),
    });
  const host = async () =>
    (await request("/api/cart", {}, owner, "GET")).json();
  const menu = async (member: string) => (await guest(member)).json();
  const write = async (member: string, path: string, body: object = {}) => {
    const version = (await host()).version;
    return guest(member, path, { version, ...body });
  };
  return { request, issue, owner, rotate, guest, host, menu, write, key };
}
test("two guests can share a dish without sharing edit access, private details or checkout rights", async (t) => {
  const { request, owner, host, guest, menu, write, key } =
    await groupFixture(t);
  const dish = { dish_id: "D0001" };
  assert.equal(
    (await write("a", "add", { ...dish, nickname: "ఆశ" })).status,
    200,
  );
  assert.equal((await write("b", "remove", dish)).status, 409);
  assert.equal(
    (await write("b", "add", { ...dish, nickname: "Sam" })).status,
    200,
  );
  const mine = await menu("b");
  assert.equal(mine.mine.nickname, "Sam");
  assert.equal(mine.mine.subtotal, 343);
  assert.doesNotMatch(
    JSON.stringify(mine),
    /ఆశ|Private drop-off|coordinates|user_id|budget|confirmation|member|contributions/,
  );
  assert.equal((await write("b", "ready", { ready: true })).status, 200);
  const cart = await host();
  assert.equal(cart.total, 1029);
  assert.deepEqual(
    cart.contributions.map((p: schema.Contribution) => p.nickname),
    ["Host", "ఆశ", "Sam"],
  );
  assert.equal(cart.contributions[2].ready, true);
  assert.equal(
    (await guest("a", "remove", { ...dish, version: mine.version })).status,
    409,
  );
  assert.equal((await write("a", "remove", dish)).status, 200);
  assert.equal((await write("a", "remove", dish)).status, 409);
  assert.equal((await host()).total, 686);
  assert.equal((await menu("a")).mine, undefined);
  const raw = await (await request("/api/cart", {}, owner)).json();
  assert.ok(!("contributions" in raw));
  assert.equal(
    (
      await request(
        "/api/group/pause",
        { paused: true, version: cart.version },
        key,
      )
    ).status,
    401,
  );
  assert.equal((await request("/api/cart", {}, key, "GET")).status, 401);
});

test("guest preferences and spending limit are checked for direct writes and can be tightened before removal", async (t) => {
  const { guest, write, host } = await groupFixture(t);
  const preferences = {
    diet: "veg",
    allergens: ["peanut", "tree_nut"],
    limit: 350,
  };
  const menu = await (await guest("a", "menu", { preferences })).json();
  assert.ok(
    !menu.dishes.some((d: schema.Dish) => ["D0010", "D0003"].includes(d.id)),
  );
  for (const dish_id of ["D0010", "D0003"])
    assert.equal(
      (await write("a", "add", { preferences, dish_id })).status,
      409,
    );
  const next = await (
    await write("a", "add", { preferences, dish_id: "D0005" })
  ).json();
  assert.equal(next.mine.subtotal, 286);
  assert.ok(!next.dishes.some((d: { available: boolean }) => d.available));
  const failed = await write("a", "add", { preferences, dish_id: "D0001" });
  assert.equal((await failed.json()).code, "PERSONAL_LIMIT");
  assert.equal((await host()).total, 629);
  const stricter = { ...preferences, limit: 200 };
  assert.equal(
    (await write("a", "ready", { preferences: stricter, ready: true })).status,
    409,
  );
  assert.equal(
    (await write("a", "remove", { preferences: stricter, dish_id: "D0005" }))
      .status,
    200,
  );
  assert.equal((await host()).total, 343);
});

test("paused guest writes, stale host edits and replayed portions cannot change the reviewed bill", async (t) => {
  const { host, request, owner, guest, write, menu, issue } =
    await groupFixture(t);
  const first = await host();
  const add = () =>
    guest("a", "add", {
      version: first.version,
      dish_id: "D0005",
      nickname: "Sam",
    });
  assert.deepEqual(
    (await Promise.all([add(), add()])).map((r) => r.status).sort(),
    [200, 409],
  );
  const pause = (paused: boolean, version: number) =>
    request("/api/group/pause", { paused, version }, owner);
  assert.equal((await pause(true, first.version)).status, 409);
  assert.equal(
    (
      await request(
        "/api/group/quantity",
        { version: first.version, dish_id: "D0001", quantity: 0 },
        owner,
      )
    ).status,
    409,
  );
  const preview = async () =>
    (await request("/api/orders/preview", {}, owner)).json();
  const place = (confirmation_id: string) =>
    request("/api/orders/place", { confirmation_id }, owner);
  const old = await preview();
  assert.equal((await pause(true, old.version)).status, 200);
  assert.equal((await place(old.confirmation_id)).status, 409);
  assert.ok((await menu("a")).paused);
  for (const action of ["add", "remove", "ready"])
    assert.equal(
      (
        await write(
          "a",
          action,
          action === "ready" ? { ready: true } : { dish_id: "D0005" },
        )
      ).status,
      409,
    );
  assert.equal((await pause(false, (await host()).version)).status, 200);
  assert.equal((await write("a", "ready", { ready: true })).status, 200);
  assert.equal((await request("/api/group", {}, owner, "DELETE")).status, 204);
  assert.equal((await guest("a")).status, 410);
  assert.equal((await place((await preview()).confirmation_id)).status, 200);
  const [order] = await (await request("/api/orders", {}, owner, "GET")).json();
  assert.deepEqual(
    order.contributions.map((p: schema.Contribution) => p.subtotal),
    [343, 286],
  );
  assert.equal(order.contributions[1].nickname, "Sam");
  assert.deepEqual(
    await (await request("/api/orders", {}, await issue(), "GET")).json(),
    [],
  );
  assert.equal((await host()).contributions, undefined);
});

test("link rotation separates guest identities and host edits reconcile contributions", async (t) => {
  const { host, request, owner, rotate, guest, write } = await groupFixture(t);
  for (const member of ["a", "b"]) {
    assert.ok((await write(member, "add", { dish_id: "D0001" })).ok);
    assert.ok((await write(member, "ready", { ready: true })).ok);
  }
  const replacement = await rotate();
  assert.equal((await guest("a")).status, 410);
  assert.equal(
    (await (await guest("a", "menu", {}, replacement)).json()).mine,
    undefined,
  );
  assert.equal(
    (
      await guest(
        "a",
        "remove",
        { dish_id: "D0001", version: (await host()).version },
        replacement,
      )
    ).status,
    409,
  );
  const set = (quantity: number) =>
    request("/api/cart/update", { dish_id: "D0001", quantity }, owner);
  assert.ok((await set(2)).ok);
  assert.deepEqual(
    (await host()).contributions.map((p: schema.Contribution) => p.number),
    [1, 2],
  );
  assert.ok((await set(1)).ok);
  const final = await host();
  assert.equal(final.total, 343);
  assert.deepEqual(
    final.contributions.map((p: schema.Contribution) => p.number),
    [1],
  );
  assert.ok((await set(0)).ok);
  assert.equal((await host()).contributions, undefined);
  assert.equal((await guest("a", "menu", {}, replacement)).status, 410);
});
test("read-only recommendation MCP tool respects active constraints and conceals private details", async (t) => {
  const { issue, request, client } = await setup(t);
  const token = await issue({ ...profile, address: "Private Home" });
  const sdk = await client(token);
  const tool = (await sdk.listTools()).tools.find(
    (entry) => entry.name === "recommend_dishes",
  );
  assert.equal(tool?.annotations?.readOnlyHint, true);
  assert.ok(tool?.outputSchema);
  const chat = (message: string) => request("/api/chat", { message }, token);
  await chat("My total must be 300");
  const result = await sdk.callTool({
    name: "recommend_dishes",
    arguments: { weather: "cool", max_total: 1500 },
  });
  const { picks } = schema.recommendations.parse(result.structuredContent);
  assert.ok(picks.length > 0);
  assert.ok(picks.every((p) => p.cart_total <= 300));
  assert.ok(!JSON.stringify(result).includes("Private Home"));
  assert.equal((await request("/api/weather")).status, 401);
  assert.equal(
    (await request("/api/weather", { coordinates: { lat: 1, lng: 2 } }, token))
      .status,
    400,
  );
  await chat("I have a sesame and dairy allergy");
  const response = await request("/api/recommendations", {}, token);
  assert.equal((await response.json()).code, "UNVERIFIED_ALLERGY");
});

test("typed multi-edit validates the whole cart and keeps failed batches invisible", async (t) => {
  const { client, issue, request } = await setup(t);
  const token = await issue();
  const sdk = await client(token);
  const descriptor = (await sdk.listTools()).tools.find(
    (t) => t.name === "edit_cart",
  );
  assert.ok(
    descriptor?.outputSchema &&
      descriptor.inputSchema.required?.includes("expected_version"),
  );
  const api = async (route: string, args: unknown = {}) =>
    (await request("/api/" + route, args, token)).json();
  const before = schema.cart.parse(await api("cart/add", { dish_id: "D0005" }));
  const old = await api("orders/preview");
  const set = { action: "set", dish_id: "D0005", quantity: 2 };
  const add = { action: "add", dish_id: "D0008", quantity: 1 };
  const batch = { expected_version: before.version, changes: [set, add] };
  for (const [args, code] of [
    [{ changes: [set, { ...add, dish_id: "D0010" }] }, "ALLERGEN_CONFLICT"],
    [{ changes: [set, { ...add, dish_id: "D0002" }] }, "DIET_CONFLICT"],
    [{ changes: [set, { ...add, dish_id: "D2118" }] }, "MIXED_CART"],
    [{ changes: [set, { ...add, dish_id: "D0005" }] }, "CONFLICTING_EDITS"],
    [{ changes: [set, { action: "remove", dish_id: "D0009" }] }, "NOT_FOUND"],
    [{ max_total: before.total * 2 }, "TOTAL_LIMIT"],
    [{ max_eta_minutes: 1 }, "CONSTRAINT_CONFLICT"],
    [{ expected_version: before.version + 1 }, "CART_CHANGED"],
  ] as const) {
    assert.equal((await api("cart/edit", { ...batch, ...args })).code, code);
    assert.deepEqual(schema.cart.parse(await api("cart")), before);
  }
  for (const changes of [
    [set],
    Array(7).fill(add),
    [set, { ...add, quantity: 0 }],
    [set, { ...add, price: 1 }],
  ]) {
    assert.equal(
      (await request("/api/cart/edit", { ...batch, changes }, token)).status,
      400,
    );
  }
  assert.deepEqual(schema.cart.parse(await api("cart")), before);
  const result = await sdk.callTool({ name: "edit_cart", arguments: batch });
  assert.ok(!result.isError);
  const updated = schema.cart.parse(result.structuredContent);
  assert.equal(updated.version, before.version + 1);
  assert.deepEqual(
    updated.items.map((i) => [i.id, i.quantity]),
    [
      ["D0005", 2],
      ["D0008", 1],
    ],
  );
  assert.equal(
    (await api("orders/place", { confirmation_id: old.confirmation_id })).code,
    "INVALID_CONFIRMATION",
  );
  assert.equal((await api("cart/edit", batch)).code, "CART_CHANGED");
  assert.equal(
    (await api("orders/preview", { expected_version: before.version })).code,
    "CART_CHANGED",
  );
  assert.deepEqual(schema.cart.parse(await api("cart")), updated);
  const fresh = await api("orders/preview", {
    expected_version: updated.version,
  });
  assert.equal(fresh.total, updated.total);
  assert.equal(
    (await api("orders/place", { confirmation_id: fresh.confirmation_id }))
      .status,
    "CONFIRM_AGAIN",
  );
});
test("racing cart batches commit one version and never combine stale edits", async (t) => {
  const { issue, request } = await setup(t);
  const token = await issue();
  const version = (await (await request("/api/cart", {}, token)).json())
    .version;
  const edit = (quantity: number) =>
    request(
      "/api/cart/edit",
      {
        expected_version: version,
        changes: ["D0005", "D0008"].map((dish_id) => ({
          action: "add",
          dish_id,
          quantity,
        })),
      },
      token,
    ).then((r) => r.json());
  const pair = await Promise.all([edit(1), edit(2)]);
  assert.equal(pair.filter((r) => r.code === "CART_CHANGED").length, 1);
  const cart = schema.cart.parse(
    await (await request("/api/cart", {}, token)).json(),
  );
  assert.equal(cart.version, version + 1);
  assert.equal(cart.items.length, 2);
  assert.equal(cart.items[0].quantity, cart.items[1].quantity);
  assert.ok([1, 2].includes(cart.items[0].quantity));
});

test("restore_cart uses the previous India calendar day and never includes a cancelled or foreign order", async (t) => {
  const { issue, request, tick, client, store } = await setup(t);
  const day = 86400000,
    remaining = day - ((store.now() + 330 * 60000) % day);
  // Start the session two minutes before the next midnight in India.
  tick((remaining < 180000 ? remaining + day : remaining) - 120000);
  const user = await issue({ ...profile, budget: 1500 }),
    other = await issue();
  const post = async (path: string, body: object = {}, token = user) =>
    (await request("/api/" + path, body, token)).json();
  const place = async (id: string) => {
    await post("cart/add", { dish_id: id });
    const { confirmation_id } = await post("orders/preview");
    const order = await post("orders/place", { confirmation_id });
    assert.equal(order.status, "PLACED");
    return order.order_id;
  };
  await place("D0005");
  tick(30000);
  const cancelled = await place("D0008");
  await post("orders/cancel", { order_id: cancelled });
  const version = async () => (await post("cart")).version;
  const lookup = async () => ({
    expected_version: await version(),
    source: { kind: "yesterday", milder: true },
  });
  assert.equal(
    (await post("cart/restore", await lookup())).code,
    "NO_PRIOR_ORDER",
  );
  tick(90001);
  await place("D0006");
  assert.equal(
    (
      await post(
        "cart/restore",
        { expected_version: 0, source: { kind: "yesterday" } },
        other,
      )
    ).code,
    "NO_PRIOR_ORDER",
  );
  const sdk = await client(user);
  const replay = await sdk.callTool({
    name: "restore_cart",
    arguments: await lookup(),
  });
  assert.ok(!replay.isError);
  const result = schema.cart.parse(replay.structuredContent);
  assert.equal(result.items.length, 1);
  assert.match(result.items[0].name, /Idli/);
  assert.ok(result.items[0].spice_level < 2);
  assert.doesNotMatch(
    JSON.stringify(replay.structuredContent),
    /confirmation_id|order_id|nickname|address/,
  );
  assert.equal(
    (await post("cart/restore", await lookup())).code,
    "CART_NOT_EMPTY",
  );
  assert.deepEqual(schema.cart.parse(await post("cart")), result);
});
test("restoring a basket never bypasses price, allergy, diet, version or approval checks", async (t) => {
  const { issue, request } = await setup(t);
  const token = await issue();
  const post = async (path: string, body: object = {}) =>
    (await request("/api/" + path, body, token)).json();
  const before = await post("cart/add", { dish_id: "D0005", max_total: 500 });
  const old = await post("orders/preview");
  const change = (dish_id: string, quantity = 1) => ({
    expected_version: before.version,
    source: { kind: "selection", items: [{ dish_id, quantity }] },
  });
  for (const [body, code] of [
    [change("D0010"), "ALLERGEN_CONFLICT"],
    [change("D0002"), "DIET_CONFLICT"],
    [change("D0008", 2), "TOTAL_LIMIT"],
    [{ ...change("D0008"), max_spice: 0 }, "CONSTRAINT_CONFLICT"],
    [
      { ...change("D0008"), expected_version: before.version + 1 },
      "CART_CHANGED",
    ],
  ] as const) {
    assert.equal((await post("cart/restore", body)).code, code);
    assert.deepEqual(await post("cart"), before);
  }
  const fresh = await post("cart/restore", change("D0008"));
  assert.equal(fresh.version, before.version + 1);
  assert.equal(fresh.max_total, 500);
  assert.equal(
    (await post("orders/place", { confirmation_id: old.confirmation_id })).code,
    "INVALID_CONFIRMATION",
  );
  assert.equal(
    (
      await post("cart/update", {
        dish_id: "D0008",
        quantity: 0,
        expected_version: before.version,
      })
    ).code,
    "CART_CHANGED",
  );
  assert.deepEqual(await post("cart"), fresh);
});
test("reorder excludes guest portions, even when the host and guest shared the same dish", async (t) => {
  const { request, owner, host, write } = await groupFixture(t);
  const post = async (path: string, body: object = {}) =>
    (await request("/api/" + path, body, owner)).json();
  assert.equal(
    (await write("a", "add", { dish_id: "D0001", nickname: "Guest" })).status,
    200,
  );
  assert.equal((await write("a", "add", { dish_id: "D0005" })).status, 200);
  const before = await host();
  assert.equal(
    (
      await post("cart/restore", {
        expected_version: before.version,
        source: {
          kind: "selection",
          items: [{ dish_id: "D0008", quantity: 1 }],
        },
      })
    ).code,
    "SHARED_CART",
  );
  assert.deepEqual(await host(), before);
  const { confirmation_id } = await post("orders/preview");
  assert.equal(
    (await post("orders/place", { confirmation_id })).status,
    "PLACED",
  );
  const result = await post("cart/restore", {
    expected_version: (await host()).version,
    source: { kind: "latest" },
  });
  assert.deepEqual(
    result.items.map((i: { id: string; quantity: number }) => [
      i.id,
      i.quantity,
    ]),
    [["D0001", 1]],
  );
  assert.equal(result.total, 343);
});
