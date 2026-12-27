import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { destination, discover, travel } from "../src/catalogue.ts";
import { cities, type Profile } from "../src/contracts.ts";
import { distanceKm, simulatedPosition, stageMs } from "../src/geo.ts";

test("all six offline maps match the checkout origin and contain every open restaurant", () => {
  for (const city of cities.options) {
    const p: Profile = { city, budget: 500, allergens: [], diet: "nonveg" };
    const map = JSON.parse(
      readFileSync("web/public/maps/" + city + ".json", "utf8"),
    );
    assert.equal(map.city, city);
    assert.deepEqual(map.centre, destination(p));
    assert.ok(
      map.paths.main.length > 0 &&
        map.paths.water.length > 0 &&
        map.names.length > 0,
    );
    const [[south, west], [north, east]] = map.bounds;
    for (const { restaurant: r, dishes } of discover(p)) {
      assert.ok(
        r.lat >= south && r.lat <= north && r.lng >= west && r.lng <= east,
        r.name,
      );
      const minutes = Math.ceil((distanceKm(map.centre, r) * 60) / 18);
      assert.equal(travel(p, r), minutes);
      assert.ok(
        dishes.every((d) => d.eta_minutes === minutes + d.prep_minutes),
      );
    }
  }
});
test("simulated delivery stays between saved endpoints on the accelerated clock", () => {
  const a = { lat: 13, lng: 77 },
    b = { lat: 12, lng: 78 };
  assert.deepEqual(simulatedPosition(a, b, 0), a);
  assert.deepEqual(simulatedPosition(a, b, stageMs * 3), a);
  assert.deepEqual(simulatedPosition(a, b, stageMs * 3.5), {
    lat: 12.5,
    lng: 77.5,
  });
  assert.deepEqual(simulatedPosition(a, b, stageMs * 5), b);
});
