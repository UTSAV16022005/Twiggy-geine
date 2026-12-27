import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/database.ts";
import { Commerce } from "../src/commerce.ts";
import { cities, recommend, type Profile } from "../src/contracts.ts";
import { cityCentre } from "../src/catalogue.ts";
import { weatherLookup } from "../src/weather.ts";

function setup(t: TestContext) {
  let now = Date.now();
  const db = new Store(":memory:", () => now);
  t.after(() => db.close());
  function account(city: Profile["city"] = "Bengaluru") {
    const { token } = db.create({
      city,
      diet: "veg",
      budget: 1200,
      allergens: ["peanut"],
    });
    return new Commerce(db, db.authenticate(token));
  }
  return {
    db,
    account,
    setIST: (time: string) => {
      now = Date.parse("2026-05-01T" + time + ":00+05:30");
    },
  };
}

test("automatic meal windows use Indian time, including midnight and explicit overrides", (t) => {
  const { account, setIST } = setup(t);
  const user = account();
  for (const [time, meal] of Object.entries({
    "00:00": "snack",
    "04:59": "snack",
    "05:00": "breakfast",
    "10:59": "breakfast",
    "11:00": "lunch",
    "15:59": "lunch",
    "16:00": "snack",
    "18:59": "snack",
    "19:00": "dinner",
    "22:59": "dinner",
    "23:00": "snack",
  })) {
    setIST(time);
    assert.equal(user.recommend(recommend.parse({})).meal, meal, time);
  }
  assert.equal(
    user.recommend(recommend.parse({ meal: "lunch" })).meal,
    "lunch",
  );
});
test("all cities filter before ranking and provide deterministic explanations", (t) => {
  const { account } = setup(t);
  for (const city of cities.options) {
    const user = account(city);
    const args = recommend.parse({
      quantity: 2,
      max_total: 800,
      max_eta_minutes: 50,
      exclude_allergens: ["egg"],
      weather: "rainy",
      meal: "snack",
      diet: "nonveg",
    });
    const result = user.recommend(args);
    assert.deepEqual(user.recommend(args), result);
    assert.equal(result.city, city);
    assert.ok(result.picks.length > 0, city);
    for (const p of result.picks) {
      assert.equal(p.dish.veg_type, "veg");
      assert.ok(!p.dish.allergens.some((a) => a === "peanut" || a === "egg"));
      assert.equal(p.cart_total, p.dish.price * 2);
      assert.ok(p.cart_total <= 800 && p.eta_minutes <= 50);
      assert.ok(p.reasons.length > 0);
    }
    assert.equal(user.view().total, 0);
  }
});
test("cart cap and longest ETA apply to the full order, even with relaxed inputs", (t) => {
  const c = setup(t).account();
  const cart = c.add({ dish_id: "D0001", quantity: 1, max_total: 700 });
  const { picks } = c.recommend(recommend.parse({ max_total: 1100 }));
  assert.ok(picks.length);
  for (const pick of picks) {
    assert.equal(pick.dish.restaurant_id, cart.restaurant_id);
    assert.equal(pick.cart_total, cart.total + pick.dish.price);
    assert.ok(pick.cart_total <= 700);
    assert.equal(
      pick.eta_minutes,
      Math.max(cart.eta_minutes, pick.dish.eta_minutes),
    );
  }
  assert.deepEqual(
    c.recommend(recommend.parse({ max_eta_minutes: cart.eta_minutes - 1 }))
      .picks,
    [],
  );
  assert.deepEqual(
    c.recommend(recommend.parse({ max_total: cart.total })).picks,
    [],
  );
  assert.deepEqual(c.recommend(recommend.parse({ diet: "jain" })).picks, []);
  assert.deepEqual(c.view(), cart);
});
test("guest items do not become personal favourites and accounts stay separate", (t) => {
  const { account, db } = setup(t);
  const c = account();
  c.add({ dish_id: "D0001", quantity: 1 });
  const { key } = c.share();
  Commerce.group(
    db,
    key,
    { action: "add", dish_id: "D0005", version: c.view().version },
    "a".repeat(64),
  );
  c.place(c.preview().confirmation_id);
  const remembered = (
    who: Commerce,
    dish_query: string,
    use_history = true,
  ) => {
    const { picks } = who.recommend(
      recommend.parse({ dish_query, use_history }),
    );
    assert.ok(picks.length);
    return picks.some((p) =>
      p.reasons.some((reason) => reason.includes("You chose")),
    );
  };
  assert.equal(remembered(c, "dosa"), true);
  assert.equal(remembered(c, "idli"), false);
  assert.equal(remembered(c, "dosa", false), false);
  assert.equal(remembered(account(), "dosa"), false);
});

test("city forecast sends only the public centre, shares simultaneous calls and expires", async () => {
  let time = Date.now(),
    requests = 0;
  const lookup = weatherLookup(
    async (input, init) => {
      requests++;
      const url = new URL(String(input));
      assert.equal(
        url.origin + url.pathname,
        "https://api.open-meteo.com/v1/forecast",
      );
      const { lat, lng } = cityCentre(requests === 2 ? "Pune" : "Bengaluru");
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        latitude: lat.toFixed(2),
        longitude: lng.toFixed(2),
        current: "temperature_2m,precipitation,weather_code",
        timeformat: "unixtime",
      });
      assert.equal(init?.headers, undefined);
      assert.equal(init?.redirect, "error");
      assert.ok(init?.signal);
      return Response.json({
        current: {
          time: Math.floor(time / 1000),
          temperature_2m: 35,
          precipitation: 1,
          weather_code: 0,
        },
      });
    },
    () => time,
  );
  const [first, second] = await Promise.all([
    lookup("Bengaluru"),
    lookup("Bengaluru"),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.condition, "rainy");
  await lookup("Pune");
  await lookup("Bengaluru");
  assert.equal(requests, 2);
  time += 600_001;
  await lookup("Bengaluru");
  assert.equal(requests, 3);
});
test("weather thresholds, stale data, provider failures and retry backoff", async () => {
  let time = Date.now(),
    calls = 0;
  for (const [temperature_2m, weather_code, expected] of [
    [19, 0, "cool"],
    [20, 0, "mild"],
    [30, 0, "hot"],
    [30, 61, "rainy"],
  ] as const) {
    const lookup = weatherLookup(
      async () =>
        Response.json({
          current: {
            time: Math.floor(time / 1000),
            temperature_2m,
            weather_code,
            precipitation: 0,
          },
        }),
      () => time,
    );
    assert.equal((await lookup("Delhi")).condition, expected);
  }
  const lookup = weatherLookup(
    async () => {
      calls++;
      if (calls === 1) throw new Error("private upstream error");
      if (calls === 2) return Response.json({});
      return Response.json({
        current: {
          time: Math.floor(time / 1000) - 7200,
          temperature_2m: 23,
          weather_code: 0,
          precipitation: 0,
        },
      });
    },
    () => time,
  );
  for (const expected of [1, 2, 3]) {
    for (let attempt = 0; attempt < 2; attempt++)
      await assert.rejects(lookup("Chennai"), { code: "WEATHER_UNAVAILABLE" });
    assert.equal(calls, expected);
    time += 30001;
  }
});
test("pairing explanations work both ways and never override an explicit cap", (t) => {
  const { account } = setup(t);
  const host = account();
  host.add({ dish_id: "D0005", quantity: 1 });
  const side = host.recommend(recommend.parse({ meal: "breakfast" })).picks[0];
  assert.match(side.dish.name, /Medu Vada/);
  assert.ok(side.reasons.includes("Pairs with Idli Sambar"));
  const other = account();
  other.add({ dish_id: side.dish.id, quantity: 1 });
  const reverse = other.recommend(recommend.parse({ dish_query: "idli" }))
    .picks[0];
  assert.ok(reverse.reasons.includes("Pairs with " + side.dish.name));
  assert.equal(
    host.recommend(
      recommend.parse({
        dish_query: "Medu Vada",
        max_total: host.view().total + 1,
      }),
    ).picks.length,
    0,
  );
});

test("only validated style and priority fields can influence eligible recommendations", (t) => {
  const user = setup(t).account();
  for (const preferences of [
    { styles: ["miracle"] },
    { priority: "price", approve: true },
    { styles: ["mild"], omit: Array(13).fill("rice") },
  ]) {
    assert.equal(recommend.safeParse({ preferences }).success, false);
  }
  for (const priority of ["price", "speed"]) {
    const { picks } = user.recommend(
      recommend.parse({
        preferences: { priority, styles: ["indian"], omit: ["rice", "paneer"] },
        max_total: 500,
        limit: 5,
      }),
    );
    assert.ok(picks.length >= 3);
    for (const pick of picks) {
      assert.doesNotMatch(pick.dish.name, /paneer|rice/i);
      assert.match(pick.cuisine, /indian|biryani|street food/i);
      assert.ok(
        pick.cart_total <= 500 && !pick.dish.allergens.includes("peanut"),
      );
    }
    const costs = picks.map((p) =>
      priority === "price" ? p.cart_total : p.eta_minutes,
    );
    assert.deepEqual(
      costs,
      [...costs].sort((a, b) => a - b),
    );
  }
});
