import type { z } from "zod";
import {
  type cartBatch,
  Problem,
  type Cart,
  type CartChange,
  type menu,
} from "../contracts.ts";
import type { AgentTools } from "./client.ts";
import {
  amount,
  count,
  multipleDishes,
  parseLocal,
  planSchema,
  singularDishes,
  type Plan,
} from "./intent.ts";
import { course } from "./offers.ts";

type Instruction =
  | { action: "add"; query: string; quantity: number }
  | { action: "set"; target: string; quantity: number }
  | { action: "scale"; target: string; factor: number }
  | { action: "remove"; target: string }
  | { action: "swap"; target: string; query: string };
type Request = { instructions: Instruction[]; plan: Plan };
export type ResolvedBatch = {
  input: z.infer<typeof cartBatch>;
  total: number;
  lines: string[];
};
type Menu = z.infer<typeof menu>;
const addVerb =
  /^(?:add|order|get(?: me)?|give me|bring me|i(?:'d| would) like|i want|i(?:'ll| will) have)\s+/;
const editVerb =
  /^(?:remove|drop|delete|double|triple|make|set|change|replace|swap)\s+/;
const setQuantity = new RegExp(
  "^(?:make|change|set) (.+?) (?:to )?(" + amount + ")$",
);
const portions = new RegExp(
  "^(" + amount + ") (?:more )?(?:plates? of |portions? of )?(.+)$",
);
const clean = (s: string) =>
  singularDishes(s.replace(/^(?:the |an? |my )/, "").trim());
function parseClause(
  raw: string,
  implicitAdd: boolean,
): Instruction | undefined {
  const s = raw.replace(/^please | please$/g, "");
  const swap = s.match(/^(?:replace|swap) (.+?) (?:with|for) (.+)$/);
  if (swap)
    return { action: "swap", target: clean(swap[1]), query: clean(swap[2]) };
  const set = s.match(setQuantity);
  if (set)
    return { action: "set", target: clean(set[1]), quantity: count(set[2]) };
  const edit = s.match(/^(remove|drop|delete|double|triple) (.+)$/);
  if (edit) {
    const target = clean(edit[2]);
    return ["remove", "drop", "delete"].includes(edit[1])
      ? { action: "remove", target }
      : { action: "scale", target, factor: edit[1] === "double" ? 2 : 3 };
  }
  if (editVerb.test(s) || (!implicitAdd && !addVerb.test(s))) return;
  const dish = s.replace(addVerb, "");
  const pair = dish.match(portions);
  return {
    action: "add",
    query: clean(pair?.[2] ?? dish),
    quantity: pair ? count(pair[1]) : 1,
  };
}

// Only split explicit edits. Leave choices, preferences, amounts in words and
// ingredient lists to the ordinary controller. Never execute a partial parse.
export function parseBatch(text: string): Request | "unclear" | undefined {
  const body = text
    .replace(/^(?:(?:yes|ok(?:ay)?|sure)[, ]+(?:but )?)?(?:please )?/, "")
    .replace(/[.!]+$/, "")
    .trim();
  if (!addVerb.test(body) && !editVerb.test(body)) return;
  if (!/(?:\b(?:and|plus|then)\b|[,&+])/.test(body)) return;
  const parsed = planSchema.safeParse(parseLocal(text));
  if (!parsed.success) return "unclear";
  const plan = parsed.data;
  let source = body;
  // Remove only recognized limits already captured by the shared parser.
  if (plan.max_eta_minutes !== undefined)
    source = source.replace(
      /\b(?:in|within|under|below) \d+ (?:minutes?|mins?)\b/g,
      " ",
    );
  if (plan.max_total !== undefined)
    source = source.replace(
      /\b(?:under|below|within|up to|at most|less than) (?:₹|rs\.? ?|inr ?)?\s*\d+(?: rupees)?(?![\d.])/g,
      " ",
    );
  if (plan.restaurant) source = source.replace("from " + plan.restaurant, " ");
  if (plan.diet)
    source = source.replace(
      /\b(?:i'm|i am) (?:vegetarian|veg|jain|eggetarian)\b/g,
      " ",
    );
  if (plan.exclude_allergens?.length)
    source = source.replace(
      /\b(?:no|without|avoid) (?:peanuts?|tree nuts?|milk|eggs?|gluten|dairy|shellfish|soy)\b/g,
      " ",
    );
  source = source
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[, ]+$/, "");
  const parts = source.split(
    /\s*(?:, *(?:and )?|[+&]|\b(?:and then|and|then|plus)\b)\s*/,
  );
  if (parts.length < 2) return;
  const explicit = parts
    .slice(1)
    .some((p) => editVerb.test(p) || addVerb.test(p));
  // A comma also introduces prices, restaurant preferences or allergy notes.
  if (
    !explicit &&
    !/\b(?:and|then|plus)\b|[+&]/.test(source) &&
    !multipleDishes(source)
  )
    return;
  if (
    !explicit &&
    parts
      .slice(1)
      .every((p) =>
        /^(?:no|without|avoid|allergic|keep|i'm|i am|skip|nothing|not|don't|do not|under|within|in|please|with|for)\b/.test(
          p,
        ),
      )
  )
    return;
  if (
    parts.length > 6 ||
    /\bfor (?:\d+|two|three|four|five|six|seven|eight|nine|ten)\b/.test(
      source,
    ) ||
    text.includes("?") ||
    /\b(?:or|if|unless|provided|don't|never|do not|not|instead|confirm|checkout|place|cancel|maybe|except|ignore|without confirmation)\b/.test(
      text,
    )
  )
    return "unclear";
  const instructions: Instruction[] = [];
  for (const part of parts) {
    const step = parseClause(part, instructions.at(-1)?.action === "add");
    if (
      !step ||
      ("quantity" in step && !(step.quantity >= 1 && step.quantity <= 100))
    )
      return "unclear";
    instructions.push(step);
  }
  return { instructions, plan };
}

const matches = (name: string, query: string) =>
  !!query && (" " + name.toLowerCase() + " ").includes(" " + query + " ");
export function matchLine(c: Cart, query: string) {
  const items = c.items.filter((d) => matches(d.name, query));
  return items.length === 1 ? items[0] : undefined;
}

function draft(
  cart: Cart,
  menu: Menu,
  request: Request,
): ResolvedBatch | undefined {
  const { instructions, plan } = request;
  const changes: CartChange[] = [];
  const lines: string[] = [];
  let total = cart.total;
  for (const step of instructions) {
    const old =
      step.action === "add" ? undefined : matchLine(cart, step.target);
    if (step.action !== "add" && !old) return;
    if (step.action === "remove" && old) {
      changes.push({ action: "remove", dish_id: old.id });
      total -= old.subtotal;
      continue;
    }
    if ((step.action === "set" || step.action === "scale") && old) {
      const quantity =
        step.action === "set" ? step.quantity : old.quantity * step.factor;
      if (quantity > 100)
        throw new Problem("QUANTITY_LIMIT", "Too many portions");
      changes.push({ action: "set", dish_id: old.id, quantity });
      total += (quantity - old.quantity) * old.price;
      continue;
    }
    if (step.action !== "add" && step.action !== "swap") return;
    const cheaper =
      old && /^(?:something |a )?cheaper(?: one| option)?$/.test(step.query);
    const dessert = /^desserts?$/.test(step.query);
    const candidates = menu.dishes.filter(
      (d) =>
        d.id !== old?.id &&
        d.spice_level <= (plan.max_spice ?? 5) &&
        d.spice_level >= (plan.min_spice ?? 0) &&
        d.eta_minutes <= (plan.max_eta_minutes ?? Infinity) &&
        (cheaper && old
          ? d.price < old.price &&
            course(d.name) === course(old.name) &&
            // A flexible swap must not consume the dish requested by a
            // separate addition or touch another line being edited.
            !instructions.some(
              (other) =>
                other !== step &&
                (other.action === "add"
                  ? matches(d.name, other.query)
                  : matches(d.name, other.target)),
            )
          : dessert
            ? course(d.name) === "dessert"
            : matches(d.name, step.query)),
    );
    const [dish] = candidates.sort(
      (a, b) =>
        a.price - b.price ||
        (cheaper && step.action === "swap"
          ? Number(matches(b.name, step.target)) -
            Number(matches(a.name, step.target))
          : 0) ||
        b.rating - a.rating ||
        a.eta_minutes - b.eta_minutes,
    );
    if (!dish) return;
    if (step.action === "add") {
      changes.push({
        action: "add",
        dish_id: dish.id,
        quantity: step.quantity,
      });
      lines.push(step.quantity + " × " + dish.name);
      total += step.quantity * dish.price;
    } else if (old) {
      changes.push({
        action: "swap",
        dish_id: old.id,
        replacement_id: dish.id,
      });
      total += old.quantity * (dish.price - old.price);
    }
  }
  return {
    total,
    lines,
    input: {
      changes,
      expected_version: cart.version,
      max_total: plan.max_total,
      max_eta_minutes: plan.max_eta_minutes,
      max_spice: plan.max_spice,
      diet: plan.diet,
      exclude_allergens: plan.exclude_allergens,
    },
  };
}

// Search results contain just three example dishes. Read each candidate's
// full eligible menu before comparing complete, single-restaurant baskets.
export async function resolveBatch(
  tools: AgentTools,
  cart: Cart,
  request: Request,
) {
  const { instructions, plan } = request;
  if (
    instructions.some((s) => s.action !== "add" && !matchLine(cart, s.target))
  )
    return "ambiguous";
  const first = instructions.find((s) => s.action === "add");
  const ids = cart.restaurant_id
    ? [cart.restaurant_id]
    : (
        await tools.call("search_restaurants", {
          restaurant_name: plan.restaurant,
          dish_query:
            first && !/^desserts?$/.test(first.query) ? first.query : undefined,
          min_rating: plan.min_rating,
          limit: 20,
        })
      ).restaurants.map((r) => r.id);
  let best: ResolvedBatch | undefined;
  for (const restaurant_id of ids) {
    const menu = await tools.call("get_menu", { restaurant_id });
    if (
      !menu.restaurant.is_open ||
      (plan.restaurant &&
        menu.restaurant.name.toLowerCase() !== plan.restaurant)
    )
      continue;
    const candidate = draft(cart, menu, request);
    if (candidate && (!best || candidate.total < best.total)) best = candidate;
  }
  return best;
}
