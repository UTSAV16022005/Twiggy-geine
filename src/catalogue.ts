import { distanceKm } from "./geo.ts";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  dish,
  restaurant,
  requireThat,
  type Profile,
  type Dish,
  type Restaurant,
  type search,
} from "./contracts.ts";

function load(name: string) {
  return JSON.parse(
    readFileSync(new URL("../data/" + name + ".json", import.meta.url), "utf8"),
  );
}

// Parsing removes free-text descriptions before anything reaches a client.
const restaurants = z.array(restaurant).length(120).parse(load("restaurants"));
const dishes = z.array(dish).length(3000).parse(load("dishes"));
const byRestaurant = new Map(restaurants.map((r) => [r.id, r]));
const byDish = new Map(dishes.map((d) => [d.id, d]));
// A vocabulary for the offline intent parser. Prices, availability and
// recommendations still come from the authenticated MCP tools.
export const foodNames = [
  ...new Set(dishes.map((d) => d.name.replace(/ \(.+\)$/, "").toLowerCase())),
].sort((a, b) => b.length - a.length);
const menus = new Map(
  restaurants.map((r) => [
    r.id,
    dishes.filter((d) => d.restaurant_id === r.id),
  ]),
);
if (
  byRestaurant.size !== 120 ||
  byDish.size !== 3000 ||
  [...menus.values()].some((m) => m.length !== 25)
) {
  throw new Error("Invalid catalogue IDs or menu sizes");
}

export function getRestaurant(id: string) {
  const r = byRestaurant.get(id);
  requireThat(r, "NOT_FOUND", "Restaurant not found.", 404);
  return r;
}
export function getDish(id: string) {
  const d = byDish.get(id);
  requireThat(d, "NOT_FOUND", "Dish not found.", 404);
  return d;
}
export function allows(diet: Profile["diet"], d: Dish) {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return d.veg_type !== "nonveg";
    case "jain":
      return d.veg_type === "veg" && d.jain_friendly;
    case "veg":
      return d.veg_type === "veg";
  }
}
export function stricter(a: Profile["diet"], b: Profile["diet"]) {
  const rank = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
  return rank[a] > rank[b] ? a : b;
}
const centres = new Map(
  restaurants.map(({ city }) => {
    const local = restaurants.filter((r) => r.city === city);
    const mean = (key: "lat" | "lng") =>
      local.reduce((sum, r) => sum + r[key], 0) / local.length;
    return [city, { lat: mean("lat"), lng: mean("lng") }];
  }),
);
export function cityCentre(city: Profile["city"]) {
  return centres.get(city)!;
}
export function destination(p: Profile) {
  return p.coordinates ?? cityCentre(p.city);
}
export function travel(p: Profile, r: Restaurant) {
  return Math.ceil((distanceKm(destination(p), r) * 60) / 18);
}
export function menuFor(p: Profile, id: string) {
  const r = getRestaurant(id);
  requireThat(
    r.city === p.city,
    "OUTSIDE_CITY",
    "Restaurant is outside the delivery city.",
  );
  const minutes = travel(p, r);
  return {
    restaurant: r,
    dishes: menus
      .get(id)!
      .filter(
        (d) =>
          allows(p.diet, d) &&
          !d.allergens.some((x) => p.allergens.includes(x)),
      )
      .map((d) => ({ ...d, eta_minutes: d.prep_minutes + minutes })),
  };
}
export function discover(p: Profile) {
  return restaurants
    .filter((r) => r.city === p.city && r.is_open)
    .map((r) => menuFor(p, r.id))
    .filter((m) => m.dishes.length > 0);
}
export function find(p: Profile, f: z.infer<typeof search>) {
  const query = f.query?.toLowerCase() ?? "";
  const hits = [];
  let floor = Infinity;
  for (const r of restaurants) {
    if (
      !r.is_open ||
      r.city !== p.city ||
      (f.city && r.city !== f.city) ||
      r.rating < (f.min_rating ?? 0)
    )
      continue;
    if (f.cuisine && !r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase()))
      continue;
    if (
      f.restaurant_name &&
      r.name.toLowerCase() !== f.restaurant_name.toLowerCase()
    )
      continue;
    const matches = (r.name + " " + r.cuisine).toLowerCase().includes(query);
    const offers = menuFor(p, r.id)
      .dishes.filter(
        (d) =>
          (matches || d.name.toLowerCase().includes(query)) &&
          (!f.dish_query ||
            d.name.toLowerCase().includes(f.dish_query.toLowerCase())) &&
          (!f.veg || d.veg_type === "veg") &&
          (!f.diet || allows(f.diet, d)) &&
          !d.allergens.some((x) => f.exclude_allergens?.includes(x)) &&
          d.eta_minutes <= (f.max_eta_minutes ?? Infinity) &&
          d.spice_level >= (f.min_spice ?? 0) &&
          d.spice_level <= (f.max_spice ?? 5),
      )
      .filter((d) => {
        // This aggregate runs after every non-price filter, including allergies.
        floor = Math.min(floor, d.price);
        return d.price <= (f.max_price ?? Infinity);
      })
      .sort(
        (a, b) =>
          a.eta_minutes - b.eta_minutes ||
          b.rating - a.rating ||
          a.price - b.price,
      );
    if (offers.length)
      hits.push({
        ...r,
        travel_minutes: travel(p, r),
        eta_minutes: offers[0].eta_minutes,
        matching_dishes: offers.slice(0, 3),
        match_count: offers.length,
      });
  }
  return {
    ...(!hits.length && f.max_price !== undefined
      ? { min_matching_price: Number.isFinite(floor) ? floor : null }
      : {}),
    restaurants: hits
      .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes)
      .slice(0, f.limit),
  };
}
