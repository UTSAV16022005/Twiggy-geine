import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { stricter } from "../catalogue.ts";
import * as s from "../contracts.ts";

const outputs = {
  get_usual: s.usual,
  recommend_dishes: s.recommendations,
  search_restaurants: s.results,
  get_menu: s.menu,
  view_cart: s.cart,
  add_to_cart: s.cart,
  update_cart_item: s.cart,
  edit_cart: s.cart,
  restore_cart: s.cart,
  swap_cart_item: s.cart,
  clear_cart: s.cart,
  preview_order: s.preview,
  place_order: s.placed,
  track_order: s.order,
  cancel_order: s.order,
};
type Name = keyof typeof outputs;
export type Trace = { name: Name; ms: number; ok: boolean; code?: string };
type ToolResult<N extends Name> = z.output<(typeof outputs)[N]>;

export class AgentTools {
  private restrictions: s.Restrictions = {};
  restrict(limits: s.Restrictions) {
    this.restrictions = limits;
  }
  private client = new Client({ name: "twiggy-genie-chat", version: "0.2.0" });
  trace: Trace[] = [];
  // Retain just the pre-edit view for this turn, never a preview credential.
  firstView?: s.Cart;
  emit: (event: string, value: unknown) => void;
  constructor(emit: (event: string, value: unknown) => void) {
    this.emit = emit;
  }
  async connect(port: number, token: string) {
    // Never derive an authenticated destination from request headers.
    const url = new URL("http://127.0.0.1:" + port + "/mcp");
    await this.client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: {
          headers: { Authorization: "Bearer " + token },
          redirect: "error",
        },
      }),
      { timeout: 8000 },
    );
  }
  close() {
    return this.client.close();
  }
  async call<N extends Name>(
    name: N,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult<N>> {
    if (
      [
        "search_restaurants",
        "recommend_dishes",
        "add_to_cart",
        "update_cart_item",
        "edit_cart",
        "restore_cart",
        "swap_cart_item",
      ].includes(name)
    ) {
      const extra = args as s.Restrictions;
      const guard = this.restrictions;
      if (guard.diet) args.diet = stricter(guard.diet, extra.diet ?? "nonveg");
      if (guard.max_total !== undefined) {
        const field = name === "search_restaurants" ? "max_price" : "max_total";
        args[field] = Math.min(
          guard.max_total,
          Number(args[field] ?? Infinity),
        );
      }
      args = {
        ...args,
        exclude_allergens: [
          ...new Set([
            ...(extra.exclude_allergens ?? []),
            ...(this.restrictions.exclude_allergens ?? []),
          ]),
        ],
      };
    }
    const start = performance.now();
    const entry: Trace = { name, ms: 0, ok: false };
    this.emit("tool_start", { name });
    try {
      const result = await this.client.callTool(
        { name, arguments: args },
        undefined,
        { timeout: 8000 },
      );
      if (result.isError) {
        const part = Array.isArray(result.content) ? result.content[0] : null;
        let code = "TOOL_ERROR";
        if (part?.type === "text") {
          try {
            const problem = JSON.parse(part.text);
            if (
              typeof problem.code === "string" &&
              /^[A-Z_]+$/.test(problem.code)
            )
              code = problem.code;
          } catch {
            /* The SDK also returns plain text validation errors. */
          }
        }
        entry.code = code;
        throw new s.Problem(code, "Unable to complete " + name + ".");
      }
      const parsed = outputs[name].parse(
        result.structuredContent,
      ) as ToolResult<N>;
      if (name === "view_cart") this.firstView ??= s.cart.parse(parsed);
      entry.ok = true;
      return parsed;
    } finally {
      entry.ms = Math.round(performance.now() - start);
      this.trace.push(entry);
      this.emit("tool_end", entry);
    }
  }
}
