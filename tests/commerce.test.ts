import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, Store } from "../src/database.ts";
import { Commerce } from "../src/commerce.ts";
import { getRestaurant, find, menuFor, travel } from "../src/catalogue.ts";
import {
  search,
  profile,
  allergy,
  type Profile,
  type Dish,
  type Restaurant,
} from "../src/contracts.ts";

const user: Profile = {
  city: "Bengaluru",
  diet: "veg",
  budget: 500,
  allergens: ["peanut"],
};
const dosa = { dish_id: "D0001", quantity: 1 };
const restaurants: Restaurant[] = JSON.parse(
  readFileSync("data/restaurants.json", "utf8"),
);
const dishes: Dish[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
function setup(t: TestContext, p: Partial<Profile> = {}) {
  let now = 0;
  const db = new Store(":memory:", () => now);
  t.after(() => db.close());
  const { token } = db.create({ ...user, ...p });
  const c = new Commerce(db, db.authenticate(token));
  return {
    c,
    db,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

test("usual dishes reflect frequency, recency, cancellation and current diet, allergens and city", (t) => {
  const { c } = setup(t, { allergens: [] });
  function buy(dish_id: string) {
    c.add({ dish_id, quantity: 1 });
    return c.place(c.preview().confirmation_id).order_id!;
  }
  buy("D0001");
  buy("D0010");
  assert.equal(c.usual().favorites[0].dish.id, "D0010");
  buy("D0001");
  const recent = buy("D0010");
  c.cancel(recent);
  assert.deepEqual(
    c.usual().favorites.map((f) => [f.dish.id, f.order_count]),
    [
      ["D0001", 2],
      ["D0010", 1],
    ],
  );
  c.changeProfile(user);
  assert.deepEqual(
    c.usual().favorites.map((f) => f.dish.id),
    ["D0001"],
  );
  c.changeProfile({ ...user, diet: "jain" });
  assert.deepEqual(c.usual().favorites, []);
  c.changeProfile({ ...user, city: "Delhi" });
  assert.deepEqual(c.usual().favorites, []);
});

test("all 120 menus preserve original dish IDs, prices and zero spice values without descriptions", () => {
  let count = 0,
    zero = 0;
  for (const r of restaurants) {
    const menu = menuFor(
      { ...user, diet: "nonveg", allergens: [], city: r.city },
      r.id,
    );
    assert.ok(!("description" in menu.restaurant));
    assert.equal(menu.dishes.length, 25);
    const raw = dishes.filter((d) => d.restaurant_id === r.id);
    assert.deepEqual(
      menu.dishes.map(({ id, price }) => [id, price]),
      raw.map(({ id, price }) => [id, price]),
    );
    count += menu.dishes.length;
    zero += menu.dishes.filter((d) => d.spice_level === 0).length;
  }
  assert.equal(count, 3000);
  assert.equal(zero, 430);
});

test("all 40 sample profiles get compatible search results, including empty results", () => {
  const cases = JSON.parse(readFileSync("data/intents.json", "utf8"));
  assert.equal(cases.length, 40);
  let hits = 0;
  for (const item of cases) {
    const p = profile.parse(item.profile);
    for (const r of find(p, search.parse({ limit: 20 })).restaurants) {
      assert.equal(r.city, p.city);
      assert.ok(r.is_open);
      for (const d of r.matching_dishes) {
        if (p.diet === "veg" || p.diet === "jain")
          assert.equal(d.veg_type, "veg");
        if (p.diet === "jain") assert.ok(d.jain_friendly);
        assert.ok(!d.allergens.some((a) => p.allergens.includes(a)));
        hits++;
      }
    }
  }
  assert.ok(hits > 0);
});

test("rating, cuisine, price, dietary and ETA filters apply to the same offer", () => {
  const p = { ...user, coordinates: { lat: 13.04221, lng: 77.61355 } };
  assert.equal(travel(p, getRestaurant("R001")), 0);
  const f = search.parse({
    query: "mysore",
    min_rating: 4.7,
    max_eta_minutes: 10,
    max_price: 343,
    cuisine: "south indian",
    veg: true,
  });
  const hits = find(p, f).restaurants;
  assert.ok(
    hits.some((r) =>
      r.matching_dishes.some((d) => d.id === "D0001" && d.eta_minutes === 10),
    ),
  );
  assert.ok(hits.every((r) => r.rating >= 4.7 && r.cuisine === "South Indian"));
  assert.ok(
    !find(p, { ...f, max_price: 342 }).restaurants.some((r) =>
      r.matching_dishes.some((d) => d.id === "D0001"),
    ),
  );
  assert.equal(find(p, { ...f, city: "Mumbai" }).restaurants.length, 0);
  assert.equal(
    find(p, { ...f, query: "missing restaurant" }).restaurants.length,
    0,
  );
});

test("all nine closed restaurants reject cart additions", (t) => {
  const { c } = setup(t);
  const closed = restaurants.filter((r) => !r.is_open);
  assert.equal(closed.length, 9);
  for (const r of closed) {
    c.changeProfile({ ...user, city: r.city });
    const dish = dishes.find((d) => d.restaurant_id === r.id)!;
    assert.throws(() => c.add({ dish_id: dish.id, quantity: 1 }), {
      code: "CLOSED",
    });
  }
});

test("diet, city, restaurant and quantity checks survive direct calls and failed swaps", (t) => {
  const { c } = setup(t);
  const before = c.add(dosa);
  assert.throws(
    () => c.add({ dish_id: "D0002", quantity: 1, diet: "nonveg" }),
    { code: "DIET_CONFLICT" },
  );
  assert.throws(() => c.add({ dish_id: "D0026", quantity: 1 }), {
    code: "OUTSIDE_CITY",
  });
  assert.throws(() => c.add({ dish_id: "D0452", quantity: 1 }), {
    code: "MIXED_CART",
  });
  assert.throws(() => c.add({ ...dosa, quantity: 100 }), {
    code: "QUANTITY_LIMIT",
  });
  assert.throws(() => c.swap("D0001", "D0010"), { code: "ALLERGEN_CONFLICT" });
  assert.deepEqual(c.view(), before);
});

test("each catalogue allergen blocks even a direct dish ID", (t) => {
  const { c } = setup(t);
  for (const allergen of allergy.options) {
    const d = dishes.find(
      (d) =>
        d.allergens.includes(allergen) &&
        getRestaurant(d.restaurant_id).is_open,
    )!;
    c.changeProfile({
      ...user,
      city: getRestaurant(d.restaurant_id).city,
      diet: "nonveg",
      allergens: [allergen],
    });
    assert.throws(() => c.add({ dish_id: d.id, quantity: 1 }), {
      code: "ALLERGEN_CONFLICT",
    });
    assert.equal(c.view().items.length, 0);
  }
});

test("Jain and eggetarian profiles enforce different diets", (t) => {
  const { c } = setup(t, { diet: "jain" });
  assert.throws(() => c.add(dosa), { code: "DIET_CONFLICT" });
  c.add({ dish_id: "D0005", quantity: 1 });
  c.clear();
  c.changeProfile({ ...user, city: "Delhi", diet: "eggetarian" });
  c.add({ dish_id: "D0056", quantity: 1 });
  c.clear();
  c.changeProfile({ ...user, diet: "eggetarian" });
  assert.throws(() => c.add({ dish_id: "D0002", quantity: 1 }), {
    code: "DIET_CONFLICT",
  });
});

test("explicit budget and additional exclusions persist through edits", (t) => {
  const { c } = setup(t, { allergens: [], diet: "nonveg" });
  c.add({
    ...dosa,
    max_total: 500,
    exclude_allergens: ["peanut"],
    diet: "veg",
  });
  assert.throws(() => c.set("D0001", 2), { code: "TOTAL_LIMIT" });
  assert.throws(() => c.add({ ...dosa, max_total: 1000 }), {
    code: "TOTAL_LIMIT",
  });
  assert.throws(() => c.swap("D0001", "D0010"), { code: "ALLERGEN_CONFLICT" });
  assert.throws(() => c.swap("D0001", "D0002"), { code: "DIET_CONFLICT" });
  assert.equal(c.set("D0001", 0).max_total, null);
});

test("new preview, edited cart, profile update and expiry revoke approval", (t) => {
  const { c, tick } = setup(t);
  assert.throws(() => c.preview(), { code: "EMPTY_CART" });
  c.add(dosa);
  const preview = () => c.preview().confirmation_id;
  const first = preview(),
    second = preview();
  assert.throws(() => c.place(first), { code: "INVALID_CONFIRMATION" });
  c.set("D0001", 2);
  assert.throws(() => c.place(second), { code: "INVALID_CONFIRMATION" });
  const third = preview();
  tick(300000);
  assert.throws(() => c.place(third), { code: "EXPIRED_CONFIRMATION" });
  const fourth = preview();
  assert.equal(c.changeProfile({ ...user, diet: "jain" }).cart_cleared, true);
  assert.throws(() => c.place(fourth), { code: "INVALID_CONFIRMATION" });
  assert.equal(c.view().total, 0);
});

for (const [title, quantity, budget] of [
  ["profile budget", 2, 500],
  ["₹2,000 threshold", 6, 5000],
] as const) {
  test(
    "checkout above " + title + " requires a fresh second confirmation",
    (t) => {
      const { c, db } = setup(t, { budget });
      c.add({ ...dosa, quantity });
      const first = c.preview();
      assert.ok(first.requires_extra_confirmation);
      const second = c.place(first.confirmation_id);
      assert.equal(second.status, "CONFIRM_AGAIN");
      assert.equal(
        db.db.prepare("SELECT COUNT(*) AS n FROM orders").get()!.n,
        0,
      );
      assert.throws(() => c.place(first.confirmation_id), {
        code: "INVALID_CONFIRMATION",
      });
      assert.ok(second.confirmation_id);
      assert.equal(c.place(second.confirmation_id).status, "PLACED");
      assert.throws(() => c.place(second.confirmation_id!), {
        code: "INVALID_CONFIRMATION",
      });
    },
  );
}

test("exactly ₹2,000 within budget requires one confirmation", (t) => {
  const { c } = setup(t, { budget: 2000, city: "Pune", allergens: [] });
  c.add({ dish_id: "D0558", quantity: 20 });
  const p = c.preview();
  assert.equal(p.total, 2000);
  assert.equal(p.requires_extra_confirmation, false);
  assert.equal(c.place(p.confirmation_id).status, "PLACED");
});

test("simulation progresses by elapsed time and cancellation is terminal", (t) => {
  const { c, tick } = setup(t);
  const order = () => {
    c.add(dosa);
    return c.place(c.preview().confirmation_id).order_id!;
  };
  const cancelled = order();
  c.cancel(cancelled);
  const id = order();
  for (const status of [
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ]) {
    assert.equal(c.track(id).status, status);
    if (status === "PREPARING")
      assert.throws(() => c.cancel(id), { code: "TOO_LATE" });
    tick(30000);
  }
  assert.equal(c.track(cancelled).status, "CANCELLED");
  assert.equal(c.track(id).status, "DELIVERED");
});

test("reopening the database keeps sessions, carts and confirmations", () => {
  const folder = mkdtempSync(join(tmpdir(), "twiggy-"));
  const file = join(folder, "test.sqlite");
  let store = new Store(file);
  try {
    const { token } = store.create(user);
    const c = new Commerce(store, store.authenticate(token));
    c.add(dosa);
    const p = c.preview();
    store.close();
    store = new Store(file);
    const resumed = new Commerce(store, store.authenticate(token));
    assert.equal(resumed.view().total, 343);
    assert.equal(resumed.place(p.confirmation_id).status, "PLACED");
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an empty cart keeps active chat exclusions across a database restart", () => {
  const folder = mkdtempSync(join(tmpdir(), "twiggy-"));
  const file = join(folder, "test.sqlite");
  let store = new Store(file);
  try {
    const { token } = store.create({ ...user, allergens: [] });
    const c = new Commerce(store, store.authenticate(token), digest(token));
    c.setChatLimits({ exclude_allergens: ["peanut"] });
    store.close();
    store = new Store(file);
    const resumed = new Commerce(
      store,
      store.authenticate(token),
      digest(token),
    );
    assert.deepEqual(resumed.chatLimits().exclude_allergens, ["peanut"]);
    assert.deepEqual(resumed.profile.allergens, []);
    assert.throws(() => resumed.add({ dish_id: "D0015", quantity: 1 }), {
      code: "ALLERGEN_CONFLICT",
    });
    assert.equal(resumed.view().items.length, 0);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an unresolved ingredient survives restart and prevents reuse of a checkout preview", () => {
  const folder = mkdtempSync(join(tmpdir(), "twiggy-allergy-"));
  const file = join(folder, "store.sqlite");
  let db = new Store(file);
  try {
    const { token } = db.create(user);
    const account = () =>
      new Commerce(db, db.authenticate(token), digest(token));
    const c = account();
    c.add(dosa);
    const previous = c.preview();
    c.setChatLimits({ pendingAllergens: ["soy"] });
    db.close();
    db = new Store(file);
    const resumed = account();
    assert.deepEqual(resumed.chatLimits().pendingAllergens, ["soy"]);
    assert.throws(() => resumed.place(previous.confirmation_id), {
      code: "INVALID_CONFIRMATION",
    });
    assert.throws(() => resumed.preview(), { code: "UNVERIFIED_ALLERGY" });
    assert.throws(() => resumed.add(dosa), { code: "UNVERIFIED_ALLERGY" });
    resumed.setChatLimits({ exclude_allergens: ["soy"] });
    assert.ok(resumed.preview().exclude_allergens.includes("soy"));
    assert.equal(resumed.history().length, 0);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("session mild preference survives reconnect, revokes an old preview and permits removal", (t) => {
  const { db } = setup(t);
  const { token } = db.create({ ...user, allergens: [], budget: 1000 });
  const login = () => new Commerce(db, db.authenticate(token), digest(token));
  const c = login();
  const hot = dishes.find(
    (d) =>
      d.spice_level > 1 &&
      d.veg_type === "veg" &&
      d.name.includes("Pav Bhaji") &&
      getRestaurant(d.restaurant_id).city === "Bengaluru" &&
      getRestaurant(d.restaurant_id).is_open,
  )!;
  c.add({ dish_id: hot.id, quantity: 1 });
  const old = c.preview();
  c.setChatLimits({ mildOnly: true });
  const resumed = login();
  assert.equal(resumed.chatLimits().mildOnly, true);
  assert.throws(() => resumed.place(old.confirmation_id), {
    code: "INVALID_CONFIRMATION",
  });
  assert.throws(() => resumed.preview(), { code: "SPICE_CONFLICT" });
  assert.deepEqual(resumed.set(hot.id, 0).items, []);
  assert.throws(() => resumed.add({ dish_id: hot.id, quantity: 1 }), {
    code: "SPICE_CONFLICT",
  });
  // The shared dosa fixture is a level-4 Mysore dosa.
  assert.throws(() => resumed.add(dosa), { code: "SPICE_CONFLICT" });
  const mild = dishes.find(
    (d) =>
      d.spice_level <= 1 &&
      d.veg_type === "veg" &&
      d.name.includes("Masala Dosa") &&
      getRestaurant(d.restaurant_id).city === "Bengaluru" &&
      getRestaurant(d.restaurant_id).is_open,
  )!;
  resumed.add({ dish_id: mild.id, quantity: 1 });
  assert.equal(resumed.preview().items[0].id, mild.id);
});

test("two offers based on the same cart version cannot both mutate the cart", (t) => {
  const { c } = setup(t);
  const version = c.view().version;
  const accepted = c.add({ ...dosa, expected_version: version });
  assert.equal(accepted.items[0].quantity, 1);
  assert.throws(() => c.add({ ...dosa, expected_version: version }), {
    code: "CART_CHANGED",
  });
  assert.deepEqual(c.view(), accepted);
  const fresh = c.add({ ...dosa, expected_version: accepted.version });
  assert.equal(fresh.items[0].quantity, 2);
});
