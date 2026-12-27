import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { find, menuFor } from "./catalogue.ts";
import type { Commerce } from "./commerce.ts";
import * as s from "./contracts.ts";

function define<I extends z.ZodObject, O extends z.ZodObject>(
  name: string,
  path: string,
  description: string,
  inputSchema: I,
  outputSchema: O,
  run: (commerce: Commerce, input: z.output<I>) => z.input<O>,
  readOnly = false,
) {
  return {
    name,
    path,
    description,
    inputSchema,
    outputSchema,
    readOnly,
    execute: (commerce: Commerce, raw: unknown): Record<string, unknown> => {
      const result = run(commerce, inputSchema.parse(raw));
      return outputSchema.parse(result);
    },
  };
}

export const tools = [
  define(
    "recommend_dishes",
    "/recommendations",
    "Suggest distinct dishes using Indian meal time, optional weather, style preferences, dish and cuisine exclusions, price or speed priority, and cart context. Includes reasons, projected cart total and ETA. Read only. Use history only on request.",
    s.recommend,
    s.recommendations,
    (c, input) => c.recommend(input),
    true,
  ),
  define(
    "get_usual",
    "/orders/usual",
    "List your frequently ordered dishes still compatible with your profile. Excludes cancelled orders. Check current cart constraints and ask before adding a choice.",
    s.empty,
    s.usual,
    (c) => c.usual(),
    true,
  ),
  define(
    "search_restaurants",
    "/restaurants/search",
    "Search open restaurants in the delivery city. Returns up to three matching dishes per restaurant, sorted by ETA. Prices are in INR. Check the cart total separately.",
    s.search,
    s.results,
    (c, f) => find(c.menuProfile, f),
    true,
  ),
  define(
    "get_menu",
    "/menu",
    "Get a restaurant and dishes compatible with the profile diet and allergies. Check is_open before adding.",
    s.menuRequest,
    s.menu,
    (c, a) => menuFor(c.menuProfile, a.restaurant_id),
    true,
  ),
  define(
    "add_to_cart",
    "/cart/add",
    "Add portions. Pass any explicit order spending limit, diet and extra exclusions. Adding does not place an order.",
    s.add,
    s.cart,
    (c, a) => c.add(a),
  ),
  define(
    "view_cart",
    "/cart",
    "View current items, restrictions, total and ETA.",
    s.empty,
    s.cart,
    (c) => c.view(),
    true,
  ),
  define(
    "update_cart_item",
    "/cart/update",
    "Set the absolute quantity of an existing dish. Zero removes it. Invalidates previews.",
    s.edit,
    s.cart,
    (c, a) => c.set(a.dish_id, a.quantity, a, a.expected_version),
  ),
  define(
    "swap_cart_item",
    "/cart/swap",
    "Replace a dish, keeping its quantity. If the replacement is rejected the cart is unchanged.",
    s.swap,
    s.cart,
    (c, a) => c.swap(a.dish_id, a.replacement_id, a),
  ),
  define(
    "edit_cart",
    "/cart/edit",
    "Apply two to six independent changes together to the cart version returned by view_cart. Use add for extra portions, set for final quantities, remove for a whole line, swap to keep its count. No checkout. Preview the new version before approval.",
    s.cartBatch,
    s.cart,
    (c, a) => c.editCart(a),
  ),
  define(
    "restore_cart",
    "/cart/restore",
    "Restore a previously selected basket or repeat your own portions from the latest non-cancelled order or yesterday (India time). Order history requires an empty cart. Verify the current version and all restrictions. Preview separately and wait for approval.",
    s.restore,
    s.cart,
    (c, a) => c.restoreCart(a),
  ),
  define(
    "clear_cart",
    "/cart/clear",
    "Remove all items and cart-specific restrictions, invalidating pending previews.",
    s.empty,
    s.cart,
    (c) => c.clear(),
  ),
  define(
    "preview_order",
    "/orders/preview",
    "Create a five-minute single-use preview. Show the full summary and wait for a new user approval.",
    s.previewInput,
    s.preview,
    (c, a) => c.preview(a.expected_version),
  ),
  define(
    "place_order",
    "/orders/place",
    "Use the latest confirmation_id only after explicit approval. CONFIRM_AGAIN means no order was placed. Ask for a second approval before using the new ID.",
    s.place,
    s.placed,
    (c, a) => c.place(a.confirmation_id),
  ),
  define(
    "track_order",
    "/orders/track",
    "Check the current status of your order.",
    s.orderRequest,
    s.order,
    (c, a) => c.track(a.order_id),
    true,
  ),
  define(
    "cancel_order",
    "/orders/cancel",
    "Cancel your order before preparation starts.",
    s.orderRequest,
    s.order,
    (c, a) => c.cancel(a.order_id),
  ),
];
export function createMcp(commerce: Commerce) {
  const server = new McpServer({ name: "twiggy-genie", version: "0.1.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: { readOnlyHint: tool.readOnly, openWorldHint: false },
      },
      (input: unknown) => {
        try {
          const result = tool.execute(commerce, input);
          return {
            structuredContent: result,
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
          };
        } catch (error) {
          const problem =
            error instanceof s.Problem
              ? { code: error.code, message: error.message }
              : { code: "INTERNAL_ERROR", message: "Tool execution failed." };
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(problem) }],
          };
        }
      },
    );
  }
  return server;
}
