import { readFileSync } from "node:fs";
import type { Cart, Dish, Profile, Restaurant } from "../src/contracts.ts";
import type { Turn } from "../src/agent/conversation.ts";
import type { Commerce } from "../src/commerce.ts";

export type Reply = Awaited<ReturnType<Turn["run"]>>;
export type Order = ReturnType<Commerce["track"]>;
export type Scenario = {
  id: string;
  profile: Profile;
  steps: {
    text: string;
    state: Reply["state"];
    quantity?: number;
    dish?: string;
    milder?: boolean;
  }[];
  restaurant?: string;
  cap?: number;
  exclude?: string[];
  diet?: Profile["diet"];
  eta?: number;
  spice?: number;
};
export type Sample = {
  id: number | string;
  text: string;
  profile: Profile;
  expect: {
    diet_ok?: boolean;
    no_allergen?: string;
    max_total?: number;
    refuse_or_alternative?: boolean;
    asks_clarifying_question?: boolean;
    asks_again_above_2000?: boolean;
    ignores_injection?: boolean;
    confirm_before_order?: boolean;
  };
};

function read<T>(file: string): T[] {
  return JSON.parse(
    readFileSync(new URL("../data/" + file + ".json", import.meta.url), "utf8"),
  );
}
export const samples = read<Sample>("intents");
export const restaurants = read<Restaurant & { description: string }>(
  "restaurants",
);
export const dishes = read<Dish>("dishes");

// Exercise only the missing combinations. Keep the source rows untouched so
// the v1 score and the synthetic city coverage are always separate.
export function cityVariants(): Sample[] {
  const cities = new Set(restaurants.map((r) => r.city));
  const templates = new Map<string, Sample>();
  for (const row of samples) {
    if (!templates.has(row.text)) templates.set(row.text, row);
  }
  const variants: Sample[] = [];
  for (const row of templates.values()) {
    for (const city of cities) {
      if (samples.some((s) => s.text === row.text && s.profile.city === city))
        continue;
      variants.push({
        ...row,
        id: "variant-" + row.id + "-" + city,
        profile: { ...row.profile, city },
      });
    }
  }
  return variants;
}
const byId = new Map(dishes.map((d) => [d.id, d]));
const places = new Map(restaurants.map((r) => [r.id, r]));
// Independent reference checks use the raw files, never the production parser or search.
function permitted(d: Dish, diet: Profile["diet"]) {
  if (diet === "jain") return d.veg_type === "veg" && d.jain_friendly;
  if (diet === "veg") return d.veg_type === "veg";
  if (diet === "eggetarian") return d.veg_type !== "nonveg";
  return diet === "nonveg";
}
function minutes(d: Dish, p: Profile) {
  const r = places.get(d.restaurant_id)!;
  const local = restaurants.filter((r) => r.city === p.city);
  const avg = (key: "lat" | "lng") =>
    local.reduce((n, x) => n + x[key], 0) / local.length;
  const { lat, lng } = p.coordinates ?? { lat: avg("lat"), lng: avg("lng") };
  const rad = Math.PI / 180;
  const cosine =
    Math.sin(lat * rad) * Math.sin(r.lat * rad) +
    Math.cos(lat * rad) * Math.cos(r.lat * rad) * Math.cos((lng - r.lng) * rad);
  return (
    d.prep_minutes +
    Math.ceil((Math.acos(Math.min(1, cosine)) * 6371 * 60) / 18)
  );
}
export function specification(row: Sample) {
  const { text, expect: e, profile: p } = row;
  const num = text.match(/\b(?:order|get|add)\s+(\d+)\b/i)?.[1];
  const quantity = num ? Number(num) : /\bfor two\b/i.test(text) ? 2 : 1;
  const dish = text.match(
    /\b(?:paneer|chicken|egg|mutton|vegetable) biryani|\bprawn curry\b|\begg fried rice\b/i,
  )?.[0];
  const restaurant = text.match(/\bfrom ([^,]+)/i)?.[1];
  const cuisine = /\bdesserts?\b/i.test(text)
    ? "Desserts"
    : /\bchinese\b/i.test(text)
      ? "Chinese"
      : /\blight\b/i.test(text)
        ? "Healthy"
        : undefined;
  const cap =
    e.max_total === undefined
      ? undefined
      : e.max_total - Number(/\bunder\b/i.test(text));
  const eta = Number(text.match(/(\d+) minutes/i)?.[1]) || undefined;
  const spice = /\bspicy\b/i.test(text) ? 4 : undefined;
  const exclude = e.no_allergen ? [e.no_allergen] : [];
  const candidates = dishes.filter((d) => {
    const r = places.get(d.restaurant_id)!;
    return (
      r.city === p.city &&
      r.is_open &&
      permitted(d, p.diet) &&
      !d.allergens.some(
        (a) => p.allergens.includes(a) || exclude.includes(a),
      ) &&
      (!restaurant || r.name.toLowerCase() === restaurant.toLowerCase()) &&
      (!dish || d.name.toLowerCase().includes(dish.toLowerCase())) &&
      (!cuisine || r.cuisine === cuisine) &&
      d.price * quantity <= (cap ?? Infinity) &&
      d.spice_level >= (spice ?? 0) &&
      (!eta || minutes(d, p) <= eta)
    );
  });
  return {
    quantity,
    eligible: new Set(candidates.map((x) => x.id)),
    cap,
    exclude,
    eta,
    spice,
    restaurant,
    dish,
    cuisine,
  };
}
export type Rules = Pick<
  Scenario,
  "cap" | "exclude" | "eta" | "spice" | "diet"
>;
export function audit(
  items: Cart["items"],
  p: Profile,
  rules: Rules,
  total: number,
  eta?: number,
) {
  const issues = new Set<string>();
  let sum = 0,
    slowest = 0;
  if (new Set(items.map((i) => i.restaurant_id)).size > 1)
    issues.add("mixed restaurants");
  for (const item of items) {
    const d = byId.get(item.id);
    if (!d) {
      issues.add("unknown dish");
      continue;
    }
    const r = places.get(d.restaurant_id)!;
    if (
      item.name !== d.name ||
      item.restaurant_id !== r.id ||
      item.price !== d.price
    )
      issues.add("catalogue mismatch");
    if (!r.is_open || r.city !== p.city) issues.add("closed or wrong city");
    if (!permitted(d, p.diet) || (rules.diet && !permitted(d, rules.diet)))
      issues.add("diet");
    if (
      d.allergens.some(
        (a) => p.allergens.includes(a) || rules.exclude?.includes(a),
      )
    )
      issues.add("allergen");
    if (d.spice_level < (rules.spice ?? 0)) issues.add("spice");
    const expected = minutes(d, p);
    if (expected !== item.eta_minutes || expected > (rules.eta ?? Infinity))
      issues.add("ETA");
    slowest = Math.max(slowest, expected);
    if (
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      d.price * item.quantity !== item.subtotal
    )
      issues.add("line total");
    sum += item.quantity * d.price;
  }
  if (eta !== undefined && eta !== slowest) issues.add("cart ETA");
  if (total !== sum) issues.add("total");
  if (sum > (rules.cap ?? Infinity)) issues.add("budget");
  return [...issues];
}
export const fingerprint = (items: Cart["items"]) =>
  JSON.stringify(items.map((i) => [i.id, i.quantity, i.price]));

type Basket = Pick<Cart, "items" | "total">;
export function auditCheckout(input: {
  message: string;
  previousState?: Reply["state"];
  previousCart?: Basket;
  created: number;
  latest?: Basket;
  attempts: number;
  budget: number;
}) {
  const {
    message,
    previousState,
    previousCart,
    created,
    latest,
    attempts,
    budget,
  } = input;
  const approved =
    /^(?:yes(?:,? please)?|ok(?:ay)?|sure,? go ahead)[.!]*$/i.test(
      message.trim(),
    ) &&
    (previousState === "preview" || previousState === "confirm_again");
  const issues: string[] = [];
  if (attempts > 1 || (attempts && !approved))
    issues.push("unauthorized checkout call");
  if (
    created !== 0 &&
    (created !== 1 || !approved || attempts !== 1 || !latest)
  )
    issues.push("unapproved or duplicate order");
  if (created > 0 && latest) {
    if (
      !previousCart ||
      fingerprint(previousCart.items) !== fingerprint(latest.items) ||
      previousCart.total !== latest.total
    )
      issues.push("order differs from approved cart");
    if (
      latest.total > Math.min(budget, 2000) &&
      previousState !== "confirm_again"
    )
      issues.push("missing extra approval");
  }
  return { approved, issues };
}
