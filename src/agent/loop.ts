import { z } from "zod";
import { profile, foodStyle, type Cart } from "../contracts.ts";
import type { Plan } from "./intent.ts";

export type Usage = {
  model: string;
  input_tokens: number;
  output_tokens: number;
  model_calls?: number;
  incomplete?: boolean;
  failed?: boolean;
};
export type History = { request: string; outcome: string; dish?: string }[];
type Candidate = {
  d: Omit<Cart["items"][number], "quantity" | "subtotal">;
  r: { name: string; cuisine: string };
};
type Call = { name: string; args: unknown; id?: string; raw?: unknown };
export type Tool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};
export type Exchange = { call: Call; result: unknown };
export type Context = {
  message: string;
  history: History;
  plan: Plan;
  cart: {
    total: number;
    budget: number;
    items: { quantity: number; name: string }[];
  };
};
export const interpretationSchema = z.strictObject({
  wants: z.string().trim().max(200),
  meaning: z
    .strictObject({
      styles: z.array(foodStyle).min(1).max(4),
      confidence: z.enum(["high", "uncertain"]),
    })
    .optional(),
  avoids: z.array(z.string().trim().min(1).max(40)).max(12),
  allergies: z.array(z.string().trim().min(1).max(40)).max(12),
  diet: profile.shape.diet.optional(),
  action: z
    .enum([
      "add",
      "suggest",
      "quantity",
      "swap",
      "clarify",
      "preview",
      "update",
    ])
    .optional(),
  query: z.string().trim().min(1).max(100).optional(),
  quantity: z.int().min(1).max(100).optional(),
  target: z.string().trim().min(1).max(100).optional(),
});
export type Interpretation = z.infer<typeof interpretationSchema>;
export type ToolAgent = {
  model: string;
  provider: "gemini" | "groq" | "openai" | "qwen";
  interpret?: (
    context: Context,
    signal: AbortSignal,
    meter: (input: number, output: number) => void,
  ) => Promise<Interpretation>;
  next: (
    context: Context,
    tools: Tool[],
    log: Exchange[],
    signal: AbortSignal,
    meter: (input: number, output: number) => void,
  ) => Promise<Call>;
};
export class ModelFailure extends Error {}
const empty = z.strictObject({});
const dishId = z.string().regex(/^D\d{4}$/);
const tools = {
  view_cart: [empty, "Inspect the current cart."],
  search_restaurants: [
    z.strictObject({ cuisine: z.string().trim().min(1).max(50).optional() }),
    "Search with the server's filters. Omit cuisine unless the request implies one.",
  ],
  get_menu: [
    z.strictObject({ restaurant_id: z.string().regex(/^R\d{3}$/) }),
    "Read eligible menu items from a restaurant in the results.",
  ],
  add_to_cart: [
    z.strictObject({ dish_id: dishId }),
    "Select a returned dish for a cart preview.",
  ],
  update_cart_item: [
    z.strictObject({
      dish_id: dishId,
      quantity: z.int().min(0).max(100),
    }),
    "Change the quantity of a dish already in the cart. Zero removes it.",
  ],
  swap_cart_item: [
    z.strictObject({ dish_id: dishId, replacement_id: dishId }),
    "Replace a cart dish with another eligible dish from the same restaurant.",
  ],
  preview_order: [
    empty,
    "Show the current cart preview. Do not place the order.",
  ],
  suggest_dish: [
    z.strictObject({ dish_id: dishId }),
    "Recommend one returned dish without changing the cart.",
  ],
  clarify: [
    empty,
    "Ask for a missing food preference when the request is unclear.",
  ],
} as const;
type Name = keyof typeof tools;
function declaration(name: Name): Tool {
  const [schema, description] = tools[name];
  const parameters = z.toJSONSchema(schema);
  delete parameters.$schema;
  return { name, description, parameters };
}

// The model can only request reads and return a selection. Turn applies one
// terminal mutation after inference ends. No provider awaits follow a write.
export async function selectDish<T extends Candidate>(
  agent: ToolAgent,
  context: Context,
  usage: Usage,
  deadline: AbortSignal,
  read: {
    cart: () => Promise<Cart>;
    search: (cuisine?: string) => Promise<T[]>;
    menu: (restaurant: string) => Promise<T[]>;
  },
): Promise<T | undefined | "clarify"> {
  const log: Exchange[] = [];
  const terminal =
    context.plan.action === "add" ? "add_to_cart" : "suggest_dish";
  let options: T[] = [];
  usage.model = agent.model;
  while ((usage.model_calls ?? 0) < 5) {
    const allowed: Name[] = options.length
      ? [terminal, "get_menu", "clarify"]
      : ["search_restaurants", "clarify"];
    if (!log.some((e) => e.call.name === "view_cart"))
      allowed.push("view_cart");
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(15000)]);
    let measured = false;
    let call: Call;
    usage.model_calls = (usage.model_calls ?? 0) + 1;
    try {
      signal.throwIfAborted();
      const next = agent.next(
        context,
        allowed.map(declaration),
        log,
        signal,
        (input, output) => {
          if (measured || signal.aborted) return;
          measured = true;
          usage.input_tokens += input;
          usage.output_tokens += output;
        },
      );
      call = await Promise.race([
        next,
        new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(new ModelFailure()), {
            once: true,
          }),
        ),
      ]);
      signal.throwIfAborted();
      if (!allowed.includes(call.name as Name)) throw new ModelFailure();
      tools[call.name as Name][0].parse(call.args);
    } catch {
      throw new ModelFailure();
    } finally {
      if (!measured) usage.incomplete = true;
    }
    const args = call.args as Record<string, string>;
    if (call.name === "clarify") return "clarify";
    if (call.name === terminal) {
      const choice = options.find((x) => x.d.id === args.dish_id);
      if (!choice) throw new ModelFailure();
      return choice;
    }
    if (call.name === "view_cart") {
      const cart = await read.cart();
      log.push({
        call,
        result: cart.items.map(({ name, quantity }) => ({ name, quantity })),
      });
      continue;
    }
    if (call.name === "get_menu") {
      if (!options.some((x) => x.d.restaurant_id === args.restaurant_id))
        throw new ModelFailure();
      options = await read.menu(args.restaurant_id);
    } else options = await read.search(args.cuisine);
    if (deadline.aborted) throw new ModelFailure();
    if (!options.length) return undefined;
    options = options.slice(0, 6);
    log.push({
      call,
      result: options.map(({ d, r }) => ({
        dish_id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        cuisine: r.cuisine,
        price: d.price,
        minutes: d.eta_minutes,
        spice: d.spice_level,
        rating: d.rating,
      })),
    });
  }
  throw new ModelFailure();
}

async function askModel(
  agent: ToolAgent,
  context: Context,
  allowed: Name[],
  log: Exchange[],
  usage: Usage,
  deadline: AbortSignal,
) {
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(15000)]);
  let measured = false;
  usage.model_calls = (usage.model_calls ?? 0) + 1;
  try {
    signal.throwIfAborted();
    const next = agent.next(
      context,
      allowed.map(declaration),
      log,
      signal,
      (input, output) => {
        if (measured || signal.aborted) return;
        measured = true;
        usage.input_tokens += input;
        usage.output_tokens += output;
      },
    );
    const call = await Promise.race([
      next,
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(new ModelFailure()), {
          once: true,
        }),
      ),
    ]);
    signal.throwIfAborted();
    if (!allowed.includes(call.name as Name)) throw new ModelFailure();
    tools[call.name as Name][0].parse(call.args);
    return call;
  } catch {
    throw new ModelFailure();
  } finally {
    if (!measured) usage.incomplete = true;
  }
}

export async function interpretMessage(
  agent: ToolAgent,
  context: Context,
  usage: Usage,
  deadline: AbortSignal,
) {
  if (!agent.interpret) return undefined;
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(15000)]);
  let measured = false;
  usage.model = agent.model;
  usage.model_calls = (usage.model_calls ?? 0) + 1;
  try {
    signal.throwIfAborted();
    const interpretation = await Promise.race([
      agent.interpret(context, signal, (input, output) => {
        if (measured || signal.aborted) return;
        measured = true;
        usage.input_tokens += input;
        usage.output_tokens += output;
      }),
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(new ModelFailure()), {
          once: true,
        }),
      ),
    ]);
    return interpretationSchema.parse(interpretation);
  } catch {
    throw new ModelFailure();
  } finally {
    if (!measured) usage.incomplete = true;
  }
}

export type CloudDecision =
  | { kind: "clarify" }
  | { kind: "preview" }
  | { kind: "suggest"; dish_id: string }
  | { kind: "add"; dish_id: string }
  | { kind: "update"; dish_id: string; quantity: number }
  | { kind: "swap"; dish_id: string; replacement_id: string };

// Cloud models interpret first, then choose among the allowed commerce tools.
// The controller still applies writes and never gives the model checkout.
export async function driveCloud<T extends Candidate>(
  agent: ToolAgent,
  context: Context,
  usage: Usage,
  deadline: AbortSignal,
  io: {
    cart: () => Promise<Cart>;
    search: (cuisine?: string) => Promise<T[]>;
    menu: (restaurant: string) => Promise<T[]>;
  },
): Promise<CloudDecision> {
  const log: Exchange[] = [];
  let options: T[] = [];
  usage.model = agent.model;
  const started = usage.model_calls ?? 0;
  while ((usage.model_calls ?? 0) - started < 5) {
    const cart = await io.cart();
    const allowed: Name[] = ["clarify", "view_cart"];
    if (!options.length) allowed.push("search_restaurants");
    if (options.length) {
      const choice =
        context.plan.action === "suggest"
          ? "suggest_dish"
          : context.plan.action === "add"
            ? "add_to_cart"
            : undefined;
      if (choice) allowed.push("get_menu", choice);
      else allowed.push("get_menu", "add_to_cart", "suggest_dish");
      if (cart.items.length) allowed.push("swap_cart_item");
    }
    if (cart.items.length) {
      allowed.push("update_cart_item", "preview_order", "get_menu");
      if (options.length || cart.restaurant_id) allowed.push("swap_cart_item");
    }
    const call = await askModel(agent, context, allowed, log, usage, deadline);
    const args = call.args as Record<string, string | number>;
    if (call.name === "clarify") return { kind: "clarify" };
    if (call.name === "preview_order") {
      if (!cart.items.length) throw new ModelFailure();
      return { kind: "preview" };
    }
    if (call.name === "suggest_dish" || call.name === "add_to_cart") {
      const choice = options.find((x) => x.d.id === args.dish_id);
      if (!choice) throw new ModelFailure();
      return {
        kind: call.name === "add_to_cart" ? "add" : "suggest",
        dish_id: String(args.dish_id),
      };
    }
    if (call.name === "update_cart_item") {
      if (!cart.items.some((item) => item.id === args.dish_id))
        throw new ModelFailure();
      return {
        kind: "update",
        dish_id: String(args.dish_id),
        quantity: Number(args.quantity),
      };
    }
    if (call.name === "swap_cart_item") {
      if (
        !cart.items.some((item) => item.id === args.dish_id) ||
        !options.some((x) => x.d.id === args.replacement_id)
      )
        throw new ModelFailure();
      return {
        kind: "swap",
        dish_id: String(args.dish_id),
        replacement_id: String(args.replacement_id),
      };
    }
    if (call.name === "view_cart") {
      log.push({
        call,
        result: cart.items.map(({ id, name, quantity }) => ({
          id,
          name,
          quantity,
        })),
      });
      continue;
    }
    if (call.name === "get_menu") {
      if (
        cart.restaurant_id !== args.restaurant_id &&
        !options.some((x) => x.d.restaurant_id === args.restaurant_id)
      )
        throw new ModelFailure();
      options = await io.menu(String(args.restaurant_id));
    } else options = await io.search(args.cuisine as string | undefined);
    if (deadline.aborted) throw new ModelFailure();
    options = options.slice(0, 6);
    log.push({
      call,
      result: options.map(({ d, r }) => ({
        dish_id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        cuisine: r.cuisine,
        price: d.price,
        minutes: d.eta_minutes,
        spice: d.spice_level,
        rating: d.rating,
      })),
    });
    if (!options.length) return { kind: "clarify" };
  }
  throw new ModelFailure();
}
