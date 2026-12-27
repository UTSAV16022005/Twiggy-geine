import { z } from "zod";

export const cities = z.enum([
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
]);
export const allergy = z.enum([
  "peanut",
  "tree_nut",
  "dairy",
  "egg",
  "gluten",
  "shellfish",
  "soy",
]);
const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const price = z.int().min(0).max(10000000);
const rating = z.number().min(0).max(5);
const spice = z.int().min(0).max(5);
const label = z.string().trim().min(1).max(120);
const coords = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export const profile = z.strictObject({
  diet,
  allergens: z.array(allergy).max(7).default([]),
  city: cities,
  budget: price.default(500),
  address: z.string().trim().min(1).max(300).optional(),
  coordinates: coords.optional(),
});
export type Profile = z.infer<typeof profile>;

export const restaurant = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: label,
  city: cities,
  cuisine: label,
  ...coords.shape,
  rating,
  open_hours: label,
  is_open: z.boolean(),
  price_band: z.int().min(1).max(4),
});
export const dish = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: restaurant.shape.id,
  name: label,
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: spice,
  allergens: z.array(allergy),
  price,
  prep_minutes: z.int().positive(),
  rating,
});
export type Restaurant = z.infer<typeof restaurant>;
export type Dish = z.infer<typeof dish>;
const offer = dish.extend({ eta_minutes: z.int().positive() });
export const usual = z.object({
  favorites: z.array(
    z.object({
      dish: offer,
      restaurant_name: label,
      cuisine: label,
      restaurant_rating: rating,
      order_count: z.int().positive(),
    }),
  ),
});
export const search = z.strictObject({
  query: label
    .optional()
    .describe("Text in a restaurant, cuisine or dish name"),
  city: cities.optional(),
  dish_query: label.optional().describe("Match only dish names"),
  restaurant_name: label
    .optional()
    .describe("Require this exact restaurant name"),
  cuisine: label.optional(),
  veg: z.boolean().optional(),
  diet: diet.optional(),
  exclude_allergens: z.array(allergy).max(7).optional(),
  min_rating: rating.optional().describe("Minimum restaurant rating"),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
  max_price: price.optional(),
  max_eta_minutes: z.int().positive().optional(),
  limit: z.int().min(1).max(20).default(10),
});
export const results = z.object({
  // Only for empty price-filtered searches. No over-limit dish is offered.
  min_matching_price: price.nullable().optional(),
  restaurants: z.array(
    restaurant.extend({
      travel_minutes: z.int(),
      eta_minutes: z.int(),
      matching_dishes: z.array(offer),
      match_count: z.int(),
    }),
  ),
});
export const menuRequest = z.strictObject({
  restaurant_id: restaurant.shape.id,
});
export const menu = z.object({ restaurant, dishes: z.array(offer) });
const quantity = z.int().min(1).max(100);
export const add = z.strictObject({
  dish_id: dish.shape.id,
  quantity: quantity.default(1),
  expected_version: z
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Cart version seen when offering this dish. Reject the add if the cart changed.",
    ),
  max_total: price
    .optional()
    .describe(
      "Hard cap for this cart in rupees. Retained until the cart is cleared.",
    ),
  exclude_allergens: z
    .array(allergy)
    .max(7)
    .optional()
    .describe("Additional exclusions for this cart"),
  diet: diet
    .optional()
    .describe(
      "Additional restriction for this cart. Cannot relax the profile diet.",
    ),
});
export const cartRestrictions = add.omit({
  dish_id: true,
  quantity: true,
  expected_version: true,
});
export type Restrictions = z.infer<typeof cartRestrictions>;
export const edit = cartRestrictions.extend({
  expected_version: z.int().nonnegative().optional(),
  dish_id: dish.shape.id,
  quantity: z.int().min(0).max(100),
});
export const swap = cartRestrictions.extend({
  dish_id: dish.shape.id,
  replacement_id: dish.shape.id,
});
const version = z.int().nonnegative();
export const previewInput = z.strictObject({
  expected_version: version.optional(),
});
const line = z.strictObject({ dish_id: dish.shape.id });
export const cartChange = z.discriminatedUnion("action", [
  line.extend({ action: z.literal("add"), quantity }),
  line.extend({ action: z.literal("set"), quantity }),
  line.extend({ action: z.literal("remove") }),
  line.extend({ action: z.literal("swap"), replacement_id: dish.shape.id }),
]);
export type CartChange = z.infer<typeof cartChange>;
export const cartBatch = cartRestrictions.extend({
  expected_version: version,
  changes: z.array(cartChange).min(2).max(6),
  max_eta_minutes: z.int().positive().optional(),
  max_spice: spice.optional(),
});
// A recalled basket contains only catalogue IDs and portions. Prices, menu
// eligibility, delivery address and approvals always come from a fresh quote.
export const restore = cartRestrictions.extend({
  expected_version: version,
  source: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("selection"),
      items: z.array(line.extend({ quantity })).min(1).max(25),
    }),
    z.strictObject({
      kind: z.enum(["latest", "yesterday"]),
      milder: z.boolean().default(false),
    }),
  ]),
  max_eta_minutes: z.int().positive().optional(),
  max_spice: spice.optional(),
});
export const cart = z.object({
  sharing_until: z.string().optional(),
  items: z.array(offer.extend({ quantity, subtotal: price })),
  restaurant_id: restaurant.shape.id.nullable(),
  total: price,
  budget: price,
  over_budget: z.boolean(),
  eta_minutes: z.int(),
  version: z.int(),
  max_total: price.nullable(),
  exclude_allergens: z.array(allergy),
  diet,
});
export type Cart = z.infer<typeof cart>;

const meal = z.enum(["breakfast", "lunch", "snack", "dinner"]);
export const weather = z.enum(["rainy", "hot", "cool", "mild"]);
export const foodStyle = z.enum([
  "indian",
  "comfort",
  "filling",
  "fresh",
  "crisp",
  "handheld",
  "flatbread",
  "light",
  "street",
  "sweet",
  "mild",
  "spicy",
]);
export type FoodStyle = z.infer<typeof foodStyle>;
export const preferences = z.strictObject({
  similar_to: label
    .optional()
    .describe(
      "Find a different dish with a similar serving style to this food",
    ),
  styles: z
    .array(foodStyle)
    .max(6)
    .optional()
    .describe("Qualities to match against the menu"),
  omit: z
    .array(z.string().trim().min(2).max(60))
    .max(12)
    .optional()
    .describe(
      "Dish or cuisine terms to exclude. Always use exclude_allergens for allergies.",
    ),
  priority: z.enum(["price", "speed"]).optional(),
});
export type Preferences = z.infer<typeof preferences>;
export const recommend = search
  .omit({ city: true, query: true, veg: true })
  .extend({
    preferences: preferences.optional(),
    meal: meal.optional().describe("Defaults to the current meal in India"),
    weather: weather
      .optional()
      .describe("Optional condition supplied by the user, no location lookup"),
    use_history: z
      .boolean()
      .default(false)
      .describe("Only enable when the user requests personalization"),
    quantity: quantity.default(1),
    max_total: price
      .optional()
      .describe("Upper limit for the entire cart, in rupees"),
    skip_ids: z.array(dish.shape.id).max(25).default([]),
    limit: z.int().min(1).max(8).default(4),
  });
export type RecommendationRequest = z.output<typeof recommend>;
export const recommendations = z.object({
  meal,
  weather: weather.optional(),
  version: z.int(),
  city: cities,
  picks: z.array(
    z.object({
      dish: offer,
      restaurant_name: label,
      cuisine: label,
      cart_total: price,
      eta_minutes: z.int(),
      reasons: z.array(label),
    }),
  ),
});
export type Recommendations = z.infer<typeof recommendations>;
export const empty = z.strictObject({});
export const preview = cart.extend({
  confirmation_id: z.string(),
  expires_at: z.string(),
  requires_extra_confirmation: z.boolean(),
  address: z.string(),
  city: cities,
  message: z.string(),
});
export const place = z.strictObject({
  confirmation_id: z.string().min(1).max(128),
});
export const orderRequest = z.strictObject({ order_id: z.uuid() });
export const stages = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;
export const order = z.object({
  order_id: z.uuid(),
  status: z.enum([...stages, "CANCELLED"]),
  created_at: z.string(),
  city: cities,
  address: z.string(),
  items: cart.shape.items,
  total: price,
  eta_minutes: z.int(),
});
// Only the owner's order history includes the frozen map endpoints.
// MCP tools and chat continue to use the narrower order schema.
export const shareLine = z.object({
  dish_id: dish.shape.id,
  name: label,
  quantity,
  subtotal: price,
});
export const contribution = z.object({
  number: z.int().nonnegative(),
  nickname: z.string().max(28),
  ready: z.boolean(),
  items: z.array(shareLine),
  subtotal: price,
});
export type Contribution = z.infer<typeof contribution>;
export const historyOrder = order.extend({
  contributions: z.array(contribution).optional(),
  route: z
    .object({
      restaurant: coords.extend({ name: label }),
      destination: coords,
      pinned: z.boolean(),
    })
    .optional(),
});
export const placed = z.object({
  status: z.enum(["PLACED", "CONFIRM_AGAIN"]),
  order_id: z.uuid().optional(),
  confirmation_id: z.string().optional(),
  expires_at: z.string().optional(),
  total: price,
  message: z.string(),
});

export class Problem extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function requireThat(
  ok: unknown,
  code: string,
  message: string,
  status?: number,
): asserts ok {
  if (!ok) throw new Problem(code, message, status);
}
