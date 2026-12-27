import { allows, getDish, discover, stricter } from "./catalogue.ts";
import type {
  Cart,
  Profile,
  RecommendationRequest,
  Recommendations,
  historyOrder,
} from "./contracts.ts";
import { matchPreferences } from "./semantics.ts";
import { indiaMeal, mealChoices } from "./meal.ts";

type PastOrder = Pick<
  typeof historyOrder._output,
  "city" | "items" | "contributions" | "status"
>;
const family = (name: string) => name.split(" (")[0].toLowerCase();
const snack =
  /\b(?:chaat|puri|vada|pav|dabeli|chikki|brownie|jamun|rasmalai|custard)\b/;
const mealStyles = {
  breakfast: /\b(?:idli|upma|dosa|paratha|medu vada)\b/,
  lunch: /\b(?:thali|rice|bowl|khichdi|biryani|paratha|salad|dal)\b/,
  snack,
  dinner:
    /\b(?:biryani|curry|noodles|masala|dal|thali|kadai|khichdi|rogan josh)\b/,
};
const weatherStyles = {
  rainy: {
    match: /\b(?:vada|pav|dabeli|noodles|paratha|manchurian|bhature)\b/,
    reason: "A savoury pick for rainy weather",
  },
  hot: {
    match:
      /\b(?:salad|custard|rasmalai|sprouts|lemon rice|pani puri|bhel puri)\b/,
    reason: "A refreshing pick for hot weather",
  },
  cool: {
    match: /\b(?:khichdi|dal|noodles|curry|biryani|sambar|paratha|makhani)\b/,
    reason: "A comforting pick for cooler weather",
  },
};

// Symmetric food groups keep pairing independent of restaurant and dish IDs.
// Multiple portions of one dish never give the matching side extra weight.
const pairings = [
  [/\b(?:idli|upma|dosa)\b/, /\bmedu vada\b/],
  [
    /\b(?:paratha|jeera rice)\b/,
    /\b(?:dal|curry|makhani|butter masala|kadai|butter chicken|rogan josh)\b/,
  ],
  [/\b(?:noodles|fried rice)\b/, /\b(?:manchurian|chilli paneer|kung pao)\b/],
  [/\b(?:bowl|khichdi)\b/, /\b(?:salad|sprouts)\b/],
  [/\b(?:pav|bhaji|dabeli)\b/, /\b(?:chaat|puri)\b/],
] as const;

function pairsWith(name: string, cart: Cart) {
  return cart.items.find((item) => {
    const other = family(item.name);
    return pairings.some(
      ([a, b]) =>
        (a.test(name) && b.test(other)) || (a.test(other) && b.test(name)),
    );
  });
}

// The invitation host's past meals exclude portions attributed to friends.
// Count orders rather than quantities, and group size variants by name.
function pastChoices(rows: PastOrder[], city: Profile["city"]) {
  const counts = new Map<string, number>();
  for (const o of rows) {
    if (o.city !== city || o.status === "CANCELLED") continue;
    const mine = o.contributions
      ? (o.contributions.find((p) => p.number === 0)?.items ?? [])
      : o.items;
    for (const name of new Set(mine.map((d) => family(d.name))))
      counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

export function recommendDishes(
  profile: Profile,
  cart: Cart,
  input: RecommendationRequest,
  history: PastOrder[],
  now: Date,
): Recommendations {
  const meal = input.meal ?? indiaMeal(now);
  const { weather, quantity } = input;
  const style =
    weather && weather !== "mild" ? weatherStyles[weather] : undefined;
  const preferences = {
    ...profile,
    diet: stricter(cart.diet, input.diet ?? "nonveg"),
    allergens: [
      ...new Set([
        ...cart.exclude_allergens,
        ...(input.exclude_allergens ?? []),
      ]),
    ],
  };
  // A new restriction can rule out an item already in the basket.
  if (
    cart.items.some(
      (item) =>
        !allows(preferences.diet, item) ||
        item.allergens.some((a) => preferences.allergens.includes(a)),
    )
  ) {
    return {
      meal,
      weather,
      version: cart.version,
      city: profile.city,
      picks: [],
    };
  }
  const seen = pastChoices(input.use_history ? history : [], profile.city);
  const cap = Math.min(cart.max_total ?? Infinity, input.max_total ?? Infinity);
  const skip = new Set(input.skip_ids.map((id) => family(getDish(id).name)));
  const inCart = new Set(cart.items.map((d) => family(d.name)));
  const options = [];
  for (const { restaurant: r, dishes } of discover(preferences)) {
    if (cart.restaurant_id && cart.restaurant_id !== r.id) continue;
    if (
      input.restaurant_name &&
      input.restaurant_name.toLowerCase() !== r.name.toLowerCase()
    )
      continue;
    if (
      input.cuisine &&
      !r.cuisine.toLowerCase().includes(input.cuisine.toLowerCase())
    )
      continue;
    if (r.rating < (input.min_rating ?? 0)) continue;
    for (const d of dishes) {
      const name = family(d.name);
      const total = cart.total + quantity * d.price;
      const eta = Math.max(cart.eta_minutes, d.eta_minutes);
      if (skip.has(name) || (!input.dish_query && inCart.has(name))) continue;
      if (
        input.dish_query &&
        !d.name.toLowerCase().includes(input.dish_query.toLowerCase())
      )
        continue;
      if (
        total > cap ||
        d.price > (input.max_price ?? Infinity) ||
        eta > (input.max_eta_minutes ?? Infinity) ||
        d.spice_level < (input.min_spice ?? 0) ||
        d.spice_level > (input.max_spice ?? 5) ||
        quantity + (cart.items.find((i) => i.id === d.id)?.quantity ?? 0) > 100
      )
        continue;

      // Only eligible offers reach ranking. A soft profile budget comes first.
      const fit = input.preferences
        ? matchPreferences(input.preferences, name, r.cuisine, d.spice_level)
        : { reasons: [], closeness: 0 };
      if (!fit) continue;
      const { reasons } = fit;
      let score = 0;
      const orders = seen.get(name) ?? 0;
      if (style?.match.test(name)) {
        score += 5;
        reasons.push(style.reason);
      }
      if (orders) {
        score += 3 + Math.min(orders, 3);
        reasons.push(
          orders === 1
            ? "You chose this before"
            : "You chose this in " + orders + " past orders",
        );
      }
      const pairing = pairsWith(name, cart);
      if (pairing) {
        score += 4;
        reasons.push("Pairs with " + pairing.name);
      }
      if (cart.items.length && eta === cart.eta_minutes) {
        score += 3;
        reasons.push("Keeps your cart ETA at " + eta + " min");
      }
      if (mealStyles[meal].test(name)) {
        score += 3;
        reasons.push(
          meal === "snack" ? "Good for a snack" : "Good for " + meal,
        );
      } else if (mealChoices[meal].includes(r.cuisine)) {
        score++;
        reasons.push(r.cuisine + " for " + meal);
      }
      if (total <= cart.budget)
        reasons.push("Within ₹" + cart.budget + " budget");
      else reasons.push("Above your ₹" + cart.budget + " budget");
      if (Number.isFinite(cap))
        reasons.push("₹" + (cap - total) + " left of your ₹" + cap + " limit");
      if (!score && !reasons.length)
        reasons.unshift("Rated " + d.rating.toFixed(1) + " out of 5");
      options.push({
        closeness: fit.closeness,
        score,
        over: total > cart.budget,
        pick: {
          dish: d,
          restaurant_name: r.name,
          cuisine: r.cuisine,
          cart_total: total,
          eta_minutes: eta,
          reasons,
        },
      });
    }
  }
  options.sort(
    (a, b) =>
      Number(a.over) - Number(b.over) ||
      (input.preferences?.priority === "price"
        ? a.pick.cart_total - b.pick.cart_total
        : input.preferences?.priority === "speed"
          ? a.pick.eta_minutes - b.pick.eta_minutes
          : 0) ||
      b.closeness - a.closeness ||
      b.score - a.score ||
      a.pick.eta_minutes - b.pick.eta_minutes ||
      b.pick.dish.rating - a.pick.dish.rating ||
      a.pick.dish.price - b.pick.dish.price ||
      a.pick.dish.id.localeCompare(b.pick.dish.id),
  );
  const picks: Recommendations["picks"] = [];
  for (const { pick } of options) {
    const name = family(pick.dish.name);
    if (picks.some((p) => family(p.dish.name) === name)) continue;
    picks.push(pick);
    if (picks.length === input.limit) break;
  }
  return { meal, weather, version: cart.version, city: profile.city, picks };
}
