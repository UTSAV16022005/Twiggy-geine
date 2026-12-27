import { foodNames } from "./catalogue.ts";
import type { FoodStyle, Preferences } from "./contracts.ts";

// A small, interpretable semantic index. A dish can belong to several
// concepts. Only catalogue names and cuisines contribute to these tags.
const descriptions: Record<
  FoodStyle,
  { names?: RegExp; cuisine?: RegExp; reason: string }
> = {
  indian: {
    cuisine: /^(?:north indian|south indian|biryani|street food)$/,
    reason: "An Indian menu pick",
  },
  comfort: {
    names: /\b(?:khichdi|dal|sambar|upma|butter|curry|paratha|thali)\b/,
    reason: "A homestyle comfort pick",
  },
  filling: {
    names:
      /\b(?:thali|paratha|bhature|biryani|bowl|rice|noodles|khichdi|masala dosa)\b/,
    reason: "A hearty meal idea",
  },
  fresh: {
    names: /\b(?:salad|sprouts|lemon|fruit|bhel|pani puri)\b/,
    reason: "A refreshing choice",
  },
  crisp: {
    names: /\b(?:dosa|vada|puri|chikki|fry)\b/,
    reason: "A typically crisp option",
  },
  handheld: {
    names: /\b(?:roll|pav|dabeli|paratha|vada|chikki|brownie)\b/,
    reason: "Easy to eat on the go",
  },
  flatbread: {
    names: /\b(?:paratha|dosa|bhature)\b/,
    reason: "A flatbread or savoury crêpe alternative",
  },
  light: {
    cuisine: /^healthy$/,
    names: /\b(?:salad|idli|upma|sprouts|khichdi)\b/,
    reason: "A lighter meal idea",
  },
  sweet: { cuisine: /^desserts$/, reason: "A dessert pick" },
  street: { cuisine: /^street food$/, reason: "A street food pick" },
  mild: { reason: "Mild spice level" },
  spicy: { reason: "Spice level 4 or higher" },
};
const index = new Map<string, Set<FoodStyle>>();
function stylesFor(name: string, cuisine: string) {
  const key = cuisine + "/" + name;
  let tags = index.get(key);
  if (!tags) {
    tags = new Set<FoodStyle>();
    for (const [key, entry] of Object.entries(descriptions)) {
      if (entry.names?.test(name) || entry.cuisine?.test(cuisine))
        tags.add(key as FoodStyle);
    }
    index.set(key, tags);
  }
  return tags;
}
// Project dish names and comparison foods into the same feature space.
// Similarity can influence a read-only suggestion, never authorize a write.
const comparisonFoods = new Map<string, string[]>([
  ["dosa", ["flatbread", "crisp", "filling", "dosa"]],
  ["idli", ["comfort", "light", "idli"]],
  ["biryani", ["filling", "rice", "biryani"]],
  ["noodles", ["filling", "noodles"]],
  ["pizza", ["flatbread", "handheld", "filling"]],
  ["burger", ["handheld", "filling"]],
  ["sandwich", ["handheld", "fresh"]],
  ["burrito", ["handheld", "filling", "rice"]],
  ["wrap", ["handheld", "roll"]],
  ["taco", ["handheld", "crisp"]],
]);
const features = new Map(
  foodNames.map((name) => [
    name,
    new Set([...stylesFor(name, ""), ...name.split(" ")]),
  ]),
);
export const comparisons = [...comparisonFoods.keys(), ...foodNames].sort(
  (a, b) => b.length - a.length,
);
function similarity(name: string, source: string) {
  const a = features.get(name);
  const b = features.get(source) ?? new Set(comparisonFoods.get(source));
  if (!a || contains(name, source) || !b.size) return 0;
  let shared = 0;
  for (const term of a) if (b.has(term)) shared++;
  return shared / Math.sqrt(a.size * b.size);
}
function contains(label: string, term: string) {
  return (" " + label + " ").includes(" " + term + " ");
}
export function matchPreferences(
  p: Preferences,
  name: string,
  cuisine: string,
  spice: number,
) {
  const category = cuisine.toLowerCase();
  const tags = stylesFor(name, category);
  for (const raw of p.omit ?? []) {
    const term = raw.toLowerCase();
    if (
      (term === "indian" && tags.has("indian")) ||
      contains(name, term) ||
      contains(category, term)
    )
      return;
  }
  const reasons: string[] = [];
  const closeness = p.similar_to
    ? similarity(name, p.similar_to.toLowerCase())
    : 0;
  if (p.similar_to && closeness < 0.25) return;
  for (const tag of new Set(p.styles)) {
    if (
      tag === "mild" ? spice > 1 : tag === "spicy" ? spice < 4 : !tags.has(tag)
    )
      return;
    reasons.push(descriptions[tag].reason);
  }
  if (p.omit?.length)
    reasons.push("Skipping " + p.omit.join(", ").slice(0, 100));
  if (p.priority)
    reasons.push(
      p.priority === "price"
        ? "Lower prices first"
        : "Shorter delivery times first",
    );
  return { reasons, closeness };
}
