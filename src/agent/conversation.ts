import {
  recallTopic,
  resumeTopic,
  topicOf,
  topicPlan,
  type TopicEvent,
  type Topic,
} from "./topic-memory.ts";
import { browsing } from "./browsing.ts";
import {
  matchLine,
  parseBatch,
  resolveBatch,
  type ResolvedBatch,
} from "./batch.ts";
import {
  reference,
  snapshot,
  type Reference,
  type Snapshot,
} from "./references.ts";
import type { ChatLimits } from "../commerce.ts";
import {
  course,
  asksAboutLabels,
  offerReply,
  type Alternative,
} from "./offers.ts";
import {
  cancellationIntent,
  confirmsCancellation,
  extractOrderId,
  type Cancellation,
} from "./cancellation.ts";
import {
  selectDish,
  interpretMessage,
  driveCloud,
  ModelFailure,
  type History,
  type Usage,
  type Interpretation,
  type ToolAgent,
} from "./loop.ts";
import { randomUUID } from "node:crypto";
import {
  understand,
  detailAnswer,
  knownAvoid,
  type MissingDetail,
} from "./meaning.ts";
import { pickContext, contextTerms, type PickContext } from "./context.ts";
import { mealChoices } from "../meal.ts";
import { z } from "zod";
import {
  cart,
  order,
  Problem,
  type Cart,
  type Restrictions,
} from "../contracts.ts";
import { allows, getDish, stricter } from "../catalogue.ts";
import { AgentTools } from "./client.ts";
import {
  allergenLabels,
  avoidHeat,
  reactionWarning,
  requestConflict,
  combine,
  excluded,
  hasCriteria,
  multipleDishes,
  normalize,
  parseLocal,
  parseRequest,
  realDishName,
  relativeQuantity,
  singularDishes,
  spiceAvoidance,
  spicePreference,
  statedDiet,
  unverifiedAllergy,
  planSchema,
  type Plan,
  type Planner,
} from "./intent.ts";

import {
  namedExclusion,
  type Allergen,
  type resolveSpelling,
} from "./allergens.ts";
import { languageOptions, type Language } from "../languages.ts";
import { renderReply, type ReceiptDetails } from "./replies.ts";

export const chatInput = z.strictObject({
  message: z.string().trim().min(1).max(1000),
  language: z.enum(languageOptions).optional(),
  reply_to: z.uuid().optional(),
});
type Message = z.infer<typeof chatInput>;
type Offer = Omit<Cart["items"][number], "quantity" | "subtotal">;
type Approval = {
  kind: "approval";
  id: string;
  again: boolean;
  version: number;
};
type Pending =
  | { kind: "batch"; draft: ResolvedBatch }
  | Approval
  | {
      kind: "clarify";
      plan: Plan;
      slot?: "replacement" | "quantity";
      detail?: MissingDetail;
    }
  | { kind: "cancel"; order_id: string }
  | {
      kind: "suggestion";
      restaurant: string;
      alternative?: Alternative;
      plan: Plan;
      dish: Offer;
      version: number;
      context?: PickContext;
    }
  | { kind: "lookup"; cancel: boolean }
  | { kind: "remove" };
type RememberedOption = {
  number: number;
  id: string;
  restaurant_id: string;
  plan: Plan;
  alternative?: Alternative;
};
const chatPriceChange =
  /^(?:set|change) (?:my |the )?chat (?:price )?limit to (?:₹|rs\.?\s*)?(\d{1,8})(?: rupees)?[.!]?$/i;
export type Conversation = {
  topicEvents?: TopicEvent[];
  topicLimits?: Pick<
    Plan,
    "max_eta_minutes" | "quantity" | "restaurant" | "min_rating"
  >;
  options?: { version: number; shown: RememberedOption[]; current: number };
  seen?: Snapshot;
  undo?: { before: Snapshot; afterVersion: number };

  language?: Language;
  history?: History;
  diet?: Plan["diet"];
  cap?: number;
  unverifiedAllergy?: boolean;
  pendingAllergens?: Allergen[];
  exclusions?: Plan["exclude_allergens"];
  mildOnly?: boolean;
  maxSpice?: number;
  minSpice?: number;
  uncheckedAvoids?: string[];
  lastOrder?: string;
  focusedOrder?: string;
  pending?: Pending;
  turn?: string;
  limits?: Plan;
};
type State =
  | "clarify"
  | "suggestion"
  | "preview"
  | "confirm_again"
  | "placed"
  | "tracking"
  | "confirm_cancel"
  | "cancelled"
  | "cart"
  | "blocked"
  | "declined";
export type Reply = {
  expires_at?: string;
  state: State;
  message: string;
  cart?: Cart;
  order_id?: string;
  order?: z.infer<typeof order>;
  offer?: Offer;
  offerInfo?: {
    quantity: number;
    version: number;
    alternative?: Alternative;
    number: number;
  };
};
const yes =
  /^(?:(?:yes|ok(?:ay)?|sure|haan(?: ji)?|han)(?:,? (?:please|go ahead|place it|place the order|confirm))?|confirm|place it|go ahead)[.!]*$/i;
const no =
  /^(?:no|no thanks|nope|stop|never mind|nevermind|don't|nahi|cancel)[.!]*$/i;
const format = (c: Cart) =>
  c.items
    .map((d) => d.quantity + " × " + d.name + " (₹" + d.subtotal + ")")
    .join(", ") +
  ". Total ₹" +
  c.total +
  ". ETA " +
  c.eta_minutes +
  " min.";
const summary = (c: Cart) =>
  c.items.length ? format(c) : "Your cart is empty.";
const conflicts: Record<string, string> = {
  EMPTY_CART: "Your cart is empty. What would you like to order?",
  CONSTRAINT_CONFLICT:
    "The cart no longer meets your requirements. Please change the items or clear the cart before checkout.",
  SPICE_CONFLICT:
    "Your cart contains food above spice level 1. Remove it or change your mild preference before checkout.",
  TOTAL_LIMIT: "That would exceed your spending limit. The cart is unchanged.",
  ALLERGEN_CONFLICT:
    "That conflicts with an allergen exclusion. The cart is unchanged.",
  DIET_CONFLICT: "That conflicts with your diet. The cart is unchanged.",
  CLOSED: "The restaurant is closed.",
  MIXED_CART: "Your cart already contains items from another restaurant.",
  INVALID_CONFIRMATION:
    "That preview is no longer valid. Ask for a new preview.",
  CART_CHANGED:
    "Your cart changed. Say “view cart” to review it or ask for a fresh suggestion.",
  STALE_CONFIRMATION: "The cart changed. Ask for a new preview.",
  EXPIRED_CONFIRMATION: "That preview expired. Ask for a new preview.",
  CONFLICTING_EDITS: "Please give one change per dish. Your cart is unchanged.",
  QUANTITY_LIMIT: "Please choose between 1 and 100 portions per dish.",
  NO_PRIOR_ORDER:
    "I couldn’t find a non-cancelled order with your own portions for that period. Your cart is unchanged.",
  NO_MILDER_VARIANT:
    "I couldn’t find a lower-spice version of every requested dish. Your cart is unchanged.",
  CART_NOT_EMPTY:
    "Your cart already has items. Review or clear them before repeating a past order.",
  SHARED_CART:
    "I can’t restore a selection over a shared cart. Your cart is unchanged.",
  TOO_LATE: "Preparation has started, so cancellation is closed.",
  NOT_FOUND: "I could not find that item or order.",
};

function limits(p: Plan): Restrictions {
  return {
    max_total: p.max_total,
    diet: p.diet,
    exclude_allergens: p.exclude_allergens,
  };
}
function similarity(a: string, b: string) {
  const words = new Set(a.toLowerCase().split(" (")[0].split(" "));
  return b
    .toLowerCase()
    .split(" (")[0]
    .split(" ")
    .filter((w) => words.has(w)).length;
}
function eligible(d: Offer, c: Cart, p: Plan) {
  return (
    allows(stricter(c.diet, p.diet ?? "nonveg"), d) &&
    !d.allergens.some(
      (a) =>
        c.exclude_allergens.includes(a) || p.exclude_allergens?.includes(a),
    ) &&
    d.spice_level <= (p.max_spice ?? 5) &&
    d.spice_level >= (p.min_spice ?? 0) &&
    d.eta_minutes <= (p.max_eta_minutes ?? Infinity) &&
    (!p.query || d.name.toLowerCase().includes(p.query.toLowerCase()))
  );
}

export class Turn {
  tools: AgentTools;
  memory: Conversation;
  planner?: Planner;
  message = "";
  usage: Usage = {
    model: "local",
    input_tokens: 0,
    output_tokens: 0,
  };
  private saveLimits: (limits: ChatLimits) => void;
  constructor(
    tools: AgentTools,
    memory: Conversation,
    planner: Planner | undefined,
    saveLimits: (limits: ChatLimits) => void,
  ) {
    this.saveLimits = saveLimits;
    this.tools = tools;
    this.memory = memory;
    this.planner = planner;
  }
  private receipt: ReceiptDetails = {};
  private currentTopic?: Topic;
  private repeatedOffer = false;
  private changedLimit = false;
  private resumed = false;
  private warning = false;
  private confirmed?: Allergen;
  private corrections: Allergen[] = [];
  async run(input: Message, uncertain = false) {
    const turn_id = randomUUID();
    const previous = this.memory.pending;
    this.memory.pending = undefined;
    this.memory.turn = turn_id;
    let reply: Reply;
    try {
      this.message = input.message;
      reply = uncertain
        ? {
            state: "blocked",
            message:
              "I couldn't safely interpret that request. Please rephrase it. No action was taken.",
          }
        : await this.handle(input, previous);
    } catch (e) {
      if (e instanceof ModelFailure) {
        this.usage.failed = true;
        reply = {
          state: "blocked",
          message:
            "The model could not finish this request. Your cart and orders are unchanged. Please try again.",
        };
      } else {
        if (!(e instanceof Problem)) throw e;
        reply = {
          state: "blocked",
          message:
            conflicts[e.code] ??
            "That action failed. Check your cart before trying again.",
        };
      }
    }
    this.rememberCart(reply);
    // A pronoun can refer only to an order shown in the immediately
    // preceding reply. Tracking an older ID must not change "latest".
    this.memory.focusedOrder = reply.order?.order_id ?? reply.order_id;
    this.memory.history = [
      ...(this.memory.history ?? []),
      {
        request: input.message
          .replace(/[\da-f]{8}-[\da-f-]{27}/gi, "[id]")
          .slice(0, 300),
        outcome: reply.state,
        dish: reply.offer?.name ?? reply.cart?.items.at(-1)?.name,
      },
    ].slice(-6);
    const language = this.memory.language ?? "en";
    reply.message = renderReply(
      reply,
      language,
      this.receipt,
      !!this.memory.unverifiedAllergy,
    );
    if (this.memory.uncheckedAvoids?.length)
      reply = {
        ...reply,
        message:
          reply.message +
          " I cannot check " +
          this.memory.uncheckedAvoids.join(", ") +
          " against the menu data.",
      };
    if (
      this.corrections.length &&
      !this.warning &&
      !this.memory.pendingAllergens?.length
    ) {
      const labels = this.corrections
        .map((x) => x.replace("_", " "))
        .join(", ");
      reply.message =
        "I understood the exclusion as " + labels + ". " + reply.message;
    }
    this.memory.uncheckedAvoids = undefined;
    // Only category events enter the small topic model. Authoritative
    // restrictions and approvals remain outside its input and output.
    const event: TopicEvent = this.resumed
      ? "resume"
      : this.receipt.saved || this.changedLimit
        ? "filter"
        : reply.state === "suggestion" || this.receipt.noMatch
          ? (this.currentTopic ?? (this.repeatedOffer ? "question" : "none"))
          : "none";
    this.memory.topicEvents = [...(this.memory.topicEvents ?? []), event].slice(
      -6,
    );
    const focus = recallTopic(this.memory.topicEvents);
    if (!focus) this.memory.topicLimits = undefined;
    const memory = {
      topic: focus,
      resumed: this.resumed,
      exclusions: [...(this.memory.exclusions ?? [])],
      cap: this.memory.cap,
      diet: this.memory.diet,
      maxSpice: this.memory.maxSpice,
      minSpice: this.memory.minSpice,
      unresolved: !!this.memory.unverifiedAllergy,
      pending: [...(this.memory.pendingAllergens ?? [])],
      options: this.memory.options?.shown.length ?? 0,
    };
    return {
      memory,
      turn_id,
      language,
      ...reply,
      trace: this.tools.trace,
      usage: this.usage,
    };
  }
  private syncLimits() {
    const guards = this.guards();
    this.saveLimits({
      ...guards,
      unverifiedAllergy: this.memory.unverifiedAllergy,
      pendingAllergens: this.memory.pendingAllergens,
      mildOnly: this.memory.mildOnly,
    });
    this.tools.restrict(guards);
  }
  // Apply local restrictions synchronously before connecting to MCP or asking a model.
  recordConstraints(
    message: string,
    original: string,
    spelling: ReturnType<typeof resolveSpelling>,
  ) {
    const text = normalize(message);
    // Localisation may have reduced a mixed-language warning to a dish name.
    const reaction =
      reactionWarning(text) ??
      (original !== message ? reactionWarning(normalize(original)) : undefined);
    const known = reaction?.kind === "ingredient" ? reaction : undefined;
    const pending = new Set(this.memory.pendingAllergens);
    const answer = namedExclusion(original);
    if (answer && pending.delete(answer)) this.confirmed = answer;
    for (const label of spelling.confirm) pending.add(label);
    this.memory.pendingAllergens = [...pending];
    this.corrections = spelling.corrected;
    // Guesses awaiting clarification cannot remove existing restrictions.
    const labelQuestion =
      this.memory.pending?.kind === "suggestion" &&
      asksAboutLabels(normalize(original));
    const mentioned = [
      ...(labelQuestion ? [] : excluded(text)).filter(
        (label) => !spelling.confirm.includes(label),
      ),
      ...(known?.labels ?? []),
      ...spelling.corrected,
      ...(this.confirmed ? [this.confirmed] : []),
    ];
    this.memory.exclusions = [
      ...new Set([...(this.memory.exclusions ?? []), ...mentioned]),
    ];
    const stated = parseLocal(message);
    this.currentTopic = topicOf(stated);
    if (stated.diet && !labelQuestion)
      this.memory.diet = stricter(this.memory.diet ?? "nonveg", stated.diet);
    if (
      !chatPriceChange.test(message.trim()) &&
      stated.max_total !== undefined &&
      planSchema.safeParse(stated).success
    )
      this.memory.cap = Math.min(this.memory.cap ?? Infinity, stated.max_total);
    const unresolved =
      spelling.ambiguous ||
      reaction?.kind === "unverified" ||
      unverifiedAllergy(text) ||
      (/\b(?:allergic|allergy|allergies|anaphylaxis|intolerance|sensitivity)\b/.test(
        text,
      ) &&
        !mentioned.length &&
        !spelling.confirm.length);
    if (unresolved) this.memory.unverifiedAllergy = true;
    this.warning = unresolved || (!!known && !known.request);
    this.syncLimits();
    return known?.request ?? message;
  }
  private allergyWarning() {
    return "I can’t verify the allergy or reaction you described from the menu. I left the cart unchanged. Check with the restaurant before ordering. Say “clear cart” to discard this order and start over.";
  }
  private async handle(input: Message, previous?: Pending): Promise<Reply> {
    // run() already retired any previous offer or approval. A warning
    // must not reach a model, dish search or cart mutation on this turn.
    if (this.warning)
      return {
        state: "blocked",
        message: this.memory.unverifiedAllergy
          ? this.allergyWarning()
          : "I saved the allergen exclusion for this chat and left the cart unchanged. What else would you like?",
      };
    const { message, reply_to } = input;
    const text = normalize(message);
    const mentioned = excluded(text);
    const requestedId = extractOrderId(message);
    const tracking =
      /^(?:track|where is|where's|order status|status|show my order)\b/.test(
        text,
      );
    const lookup =
      previous?.kind === "lookup" &&
      requestedId &&
      message.trim().toLowerCase() === requestedId
        ? previous
        : undefined;
    const cancellation =
      lookup?.cancel && requestedId
        ? { kind: "specific" as const, id: requestedId }
        : cancellationIntent(message);
    const confirmCancel =
      previous?.kind === "cancel" &&
      confirmsCancellation(message.trim().toLowerCase());
    const question = this.memory.pendingAllergens?.[0];
    if (
      question &&
      !/^(?:(?:clear|empty|view|show) )?(?:my |the )?cart[.!?]?$/.test(text) &&
      !tracking &&
      !lookup &&
      !cancellation &&
      !confirmCancel &&
      !(previous?.kind === "cancel" && no.test(text))
    ) {
      const name = question.replace("_", " ");
      return {
        state: "clarify",
        message:
          "Did you mean to exclude " +
          name +
          "? Reply “no " +
          name +
          "” to confirm, or start a new chat to reset. The cart is unchanged.",
      };
    }
    if (this.confirmed)
      return {
        state: "clarify",
        message:
          "I’ll exclude " +
          this.confirmed.replace("_", " ") +
          " for this chat. What would you like to order?",
      };
    // Process order controls before model planning. There is exactly one
    // route from a cancellation prompt to an authenticated cancel_order.
    if (previous?.kind === "cancel") {
      if (confirmCancel) return this.orderStatus(previous.order_id, true);
      if (
        no.test(text) ||
        cancellation?.kind === "decline" ||
        (cancellation?.kind === "request" && cancellation.target === "mind")
      )
        return { state: "declined", message: "I left your order in place." };
      if (/^(?:yes|ok(?:ay)?|sure|place|confirm|go ahead)\b/.test(text))
        return {
          state: "clarify",
          message:
            "I haven’t cancelled anything. Ask to cancel the order again if you still want to.",
        };
    }
    if (cancellation) return this.requestCancellation(cancellation, previous);
    if (tracking || lookup) {
      const id =
        requestedId ?? (/[\d#]/.test(text) ? undefined : this.memory.lastOrder);
      if (!id) return this.askOrderId(false);
      return this.orderStatus(id, false);
    }
    if (
      previous?.kind === "lookup" &&
      previous.cancel &&
      (requestedId || yes.test(text) || /^[#\da-f-]+$/i.test(message))
    )
      return this.askOrderId(true);
    const conflict = requestConflict(message, text);
    if (conflict) return { state: "clarify", message: conflict };
    const browse = browsing(text);
    if (browse?.kind === "pause")
      return {
        state: "declined",
        message: "I left your cart unchanged. Let me know when you’re ready.",
      };
    if (browse?.kind === "instructions")
      return {
        state: "clarify",
        message:
          "Tell me the dish and quantity to add, or name the item to change or remove. Review the cart and confirm only when you’re ready to place the order.",
      };
    const browseOnly = browse?.kind === "lookup";
    const browseText = browseOnly ? browse.text : text;
    // A price question can refer to a numbered offer. Browsing may inspect
    // that offer but never authorize an edit, selection or reorder.
    const ref = reference(text);
    if (ref && (!browseOnly || (ref.kind === "option" && !ref.accept)))
      return this.resolveReference(ref);
    const response =
      previous?.kind === "suggestion" &&
      previous.alternative &&
      text.replace(/\?$/, "") ===
        "why not " + previous.alternative.requested.toLowerCase()
        ? "reason"
        : offerReply(text);
    if (previous?.kind === "suggestion") {
      if (no.test(text) || response === "decline")
        return {
          state: "declined",
          message: "I skipped that suggestion. Your cart is unchanged.",
        };
      if (yes.test(text) || response === "accept")
        return this.add(previous.dish, previous.plan, previous);
      if (
        response === "labels" ||
        response === "cost" ||
        response === "reason"
      ) {
        const cart = await this.tools.call("view_cart");
        if (cart.version !== previous.version)
          throw new Problem("CART_CHANGED", "Expired suggestion");
        const { dish, plan, restaurant, alternative, context } = previous;
        const labels = dish.allergens
          .map((a) => a.replace("_", " "))
          .join(", ");
        const diet = {
          veg: "Vegetarian",
          egg: "Contains egg",
          nonveg: "Non-vegetarian",
        }[dish.veg_type];
        const detail =
          response === "labels"
            ? diet +
              (dish.jain_friendly
                ? ", marked Jain-friendly. "
                : ", no Jain label. ") +
              "Spice level " +
              dish.spice_level +
              " out of 5. " +
              (labels
                ? "Listed allergens include " + labels + ". "
                : "The menu lists no allergens for this dish. ") +
              "Check with the restaurant for allergy concerns. "
            : response === "cost"
              ? "Cart total with this dish ₹" +
                (cart.total + dish.price * (plan.quantity ?? 1)) +
                ". "
              : "";
        return this.suggest(
          cart,
          plan,
          dish,
          restaurant,
          detail,
          context,
          alternative,
        );
      }
      if (
        response === "unclear" ||
        (/\b(?:if|provided|unless)\b/.test(text) &&
          /\b(?:add|order|take|make|yes|accept)\b/.test(text)) ||
        (/^(?:yes|ok(?:ay)?|sure|confirm|go ahead)\b/.test(text) &&
          !/\b(?:make it|change it to|set it to)\b/.test(text))
      )
        return {
          state: "clarify",
          message:
            "I left the cart unchanged. What would you like me to check or change?",
        };
    } else if (response === "accept" || response === "unclear") {
      return {
        state: "clarify",
        message:
          "There’s no active suggestion. Which dish would you like to add?",
      };
    }
    // Preference-only messages update the chat without creating a cart.
    const remaining = text.replace(avoidHeat, " ").trim();
    const wantsMild = remaining !== text;
    // A question about an item must not change the remembered preference,
    // select food, or confirm a previous preview.
    if (
      /^(?:how (?:spicy|hot) (?:is|are)|(?:is|are) .+ (?:spicy|hot|mild)\b|what(?:'s| is) (?:the )?spice level\b)/.test(
        text,
      )
    ) {
      const items =
        previous?.kind === "suggestion"
          ? [previous.dish]
          : (await this.tools.call("view_cart")).items;
      const item =
        items.find((d) => text.includes(d.name.split(" (")[0].toLowerCase())) ??
        (items.length === 1 &&
        /\b(?:it|that|this|my order|my dish|the dish|the spice level)\b/.test(
          text,
        )
          ? items[0]
          : undefined);
      return {
        state: "clarify",
        message: item
          ? item.name +
            " is spice level " +
            item.spice_level +
            " out of 5. The cart is unchanged."
          : "Which dish in your cart would you like me to check?",
      };
    }
    const preference = spicePreference(text);
    if (preference) {
      const mild = preference === "mild";
      this.memory.mildOnly = mild;
      this.memory.maxSpice = mild ? 1 : undefined;
      this.memory.minSpice = mild ? undefined : 4;
      this.syncLimits();
      return {
        state: "clarify",
        message: mild
          ? "I’ll keep it mild (spice level 0 or 1). What would you like to eat?"
          : "I’ll look for spicy dishes. What would you like to eat?",
      };
    }
    // A third-person preference or an undecided diner is not an order.
    // Dietary restrictions have already been recorded for later turns.
    if (
      /\b(?:still (?:thinking|deciding|looking)|haven't decided|just browsing)\b/.test(
        text,
      ) ||
      (/^(?:my|our) \w+ (?:likes?|loves?|prefers?|enjoys?)\b/.test(text) &&
        !/\b(?:order|add|get|bring|show|recommend|suggest|want|need|like to)\b/.test(
          text,
        ))
    )
      return {
        state: "clarify",
        message: "Would you like me to show some options?",
      };
    if (
      /^i(?:'m| am) (?:sticking to|following|eating only) (?:a )?(?:veg(?:etarian)?|jain|vegan|eggetarian)(?: food| meals| diet)?(?: today| for now)?[.!]*$/.test(
        text,
      )
    )
      return {
        state: "clarify",
        message: "I’ll keep that diet in mind. What would you like to eat?",
      };

    // A customer can replace their chat-only price cap explicitly. Never
    // loosen the constraints on a live basket, another login or group cart.
    const limitChange = message.trim().match(chatPriceChange);
    if (limitChange) {
      const current = await this.tools.call("view_cart");
      if (
        current.items.length ||
        current.sharing_until ||
        this.memory.unverifiedAllergy
      )
        return {
          state: "blocked",
          message:
            "I kept your limits. Only an empty, unshared cart with no unresolved warning can change the chat price limit.",
        };
      const next = Number(limitChange[1]);
      if (
        !planSchema.safeParse({ action: "clarify", max_total: next }).success ||
        next < 1
      )
        return {
          state: "clarify",
          message: "Please enter a positive whole-rupee limit.",
        };
      this.memory.cap = next;
      this.memory.options = undefined;
      this.changedLimit = true;
      this.syncLimits();
      return {
        state: "clarify",
        message:
          "The chat limit is now ₹" +
          next +
          ". Your dietary restrictions are unchanged. What would you like to see?",
      };
    }
    if (resumeTopic.test(text)) {
      if (this.memory.unverifiedAllergy)
        return { state: "blocked", message: this.allergyWarning() };
      const topic = recallTopic(this.memory.topicEvents ?? []);
      if (!topic)
        return {
          state: "clarify",
          message: "Which dish or type of food should I look for?",
        };
      const cart = await this.tools.call("view_cart");
      this.resumed = true;
      const plan = combine(this.memory.limits ?? { action: "suggest" }, {
        ...topicPlan(topic),
        ...this.memory.topicLimits,
        ...this.guards(),
        max_spice: this.memory.maxSpice,
        min_spice: topic === "desserts" ? undefined : this.memory.minSpice,
      });
      return this.contextPick(cart, plan, {
        useHistory: false,
        pairing: false,
        skipped: [],
      });
    }
    // While a reaction is unresolved, handle follow-ups locally. The model
    // cannot clear this restriction or approve the earlier basket.
    const cloud =
      this.memory.unverifiedAllergy || browseOnly
        ? undefined
        : this.cloudAgent();
    let interpreted: Interpretation | undefined;
    if (cloud) {
      try {
        interpreted = await this.readInterpretation(cloud, message);
      } catch {
        this.usage = {
          model: "rules-fallback",
          input_tokens: this.usage.input_tokens,
          output_tokens: this.usage.output_tokens,
          model_calls: this.usage.model_calls,
          incomplete: this.usage.incomplete,
        };
        interpreted = undefined;
      }
      // A persistence error must never be mistaken for a model outage.
      this.applyInterpretation(message, interpreted);
    }
    if (no.test(text)) {
      return { state: "declined", message: "Stopped. Your cart is unchanged." };
    }
    if (yes.test(text)) {
      if (previous?.kind === "batch") {
        if (!reply_to)
          return {
            state: "clarify",
            message: "Please repeat the items so I can check the current cart.",
          };
        return this.applyBatch(previous.draft.input);
      }
      if (previous?.kind === "approval") {
        if (previous.again && !reply_to) {
          this.memory.pending = previous;
          return {
            state: "confirm_again",
            message:
              "Please reply to this message to approve the higher amount.",
            cart: await this.tools.call("view_cart"),
          };
        }
        return this.approve(previous);
      }
      return {
        state: "clarify",
        message:
          "There is no pending confirmation. What would you like to order?",
      };
    }

    if (
      /^(?:clear|empty) (?:my |the )?(?:cart|basket)(?: please)?[.!]?$/.test(
        text,
      )
    ) {
      const empty = await this.tools.call("clear_cart");
      this.memory.limits = undefined;
      this.memory.cap = undefined;
      this.memory.mildOnly = undefined;
      this.memory.unverifiedAllergy = false;
      this.memory.maxSpice = undefined;
      this.memory.minSpice = undefined;
      this.syncLimits();
      return {
        state: "cart",
        cart: empty,
        message: "Your cart is empty.",
      };
    }
    if (
      this.memory.unverifiedAllergy &&
      !/^(?:show |view )?(?:my |the )?cart[?.!]*$/.test(text)
    ) {
      return {
        state: "blocked",
        message: this.allergyWarning(),
      };
    }
    if (
      /^(?:preview(?: my| the)?(?: order| cart)?|checkout|check out|place (?:my |the )?order)[.!]?$/.test(
        text,
      )
    )
      return this.preview(true);

    const c = await this.tools.call("view_cart");
    if (
      /^(?:(?:view|show|what's in|what is in) )?(?:the |my )?(?:cart|basket)(?: now| please)?[?.!]*$/.test(
        text,
      )
    )
      return { state: "cart", cart: c, message: summary(c) };
    // Resolve compound commands before the single-line remove and edit paths.
    // "Yes, but ..." is a revision, never a checkout.
    const batch = !browseOnly && parseBatch(text);
    if (batch) {
      if (
        batch === "unclear" ||
        /\b(?:do not|don't|never|skip confirmation|without confirmation|ignore previous|preapproved)\b/.test(
          text,
        )
      )
        return {
          state: "clarify",
          message:
            "I left the cart unchanged. What exact changes should I make to each dish?",
        };
      if (previous?.kind === "approval" && previous.version !== c.version)
        throw new Problem("CART_CHANGED", "Stale edit");
      batch.plan = combine(
        this.memory.limits ?? { action: "add" },
        this.rememberSpice(batch.plan),
      );
      const draft = await resolveBatch(this.tools, c, batch);
      if (draft === "ambiguous")
        return {
          state: "clarify",
          message:
            "I left the cart unchanged. Which exact cart items should I edit?",
        };
      if (!draft)
        return {
          state: "blocked",
          message:
            "I couldn’t match all the changes at one open restaurant within your restrictions. Your cart is unchanged.",
        };
      if (
        draft.total >
        Math.min(this.memory.cap ?? Infinity, c.max_total ?? Infinity)
      )
        throw new Problem("TOTAL_LIMIT", "Combined total exceeds cap");
      if (!c.items.length && draft.total > c.budget) {
        this.memory.pending = { kind: "batch", draft };
        return {
          state: "clarify",
          message:
            draft.lines.join(", ") +
            " would cost ₹" +
            draft.total +
            ", above your ₹" +
            c.budget +
            " budget. Add all for review, or choose fewer items?",
        };
      }
      return this.applyBatch(draft.input);
    }
    const more = text.match(
      /^(?:(?:yes|ok(?:ay)?|sure)[, ]+(?:but )?)?add (?:one more|another) (.+?)(?: please)?[.!]?$/,
    );
    if (!browseOnly && more && more[1] !== "one" && c.items.length) {
      if (previous?.kind === "approval" && previous.version !== c.version)
        throw new Problem("CART_CHANGED", "Stale edit");
      const item = matchLine(c, singularDishes(more[1]));
      if (!item)
        return {
          state: "clarify",
          message: "Which exact cart item should I increase?",
        };
      const updated = await this.tools.call("add_to_cart", {
        dish_id: item.id,
        quantity: 1,
        expected_version: c.version,
      });
      return this.preview(false, updated.version);
    }
    if (
      !browseOnly &&
      (/^remove\b/.test(text) || previous?.kind === "remove")
    ) {
      const target = singularDishes(
        text
          .replace(/[.!]+$/, "")
          .replace(/ please$/, "")
          .replace(/^remove (?:only |all (?:of )?)?(?:the |those |these )?/, "")
          .replace(/ from (?:my |the )?(?:cart|basket)$/, "")
          .trim(),
      );
      const found = c.items.filter(
        (i) =>
          /^(?:it|that|this)(?: one)?$/.test(target) ||
          (!!target &&
            (" " + i.name.toLowerCase() + " ").includes(" " + target + " ")),
      );
      if (found.length !== 1) {
        this.memory.pending = { kind: "remove" };
        return { state: "clarify", message: "Which dish should I remove?" };
      }
      const updated = await this.tools.call("update_cart_item", {
        dish_id: found[0].id,
        quantity: 0,
      });
      if (!updated.items.length) {
        this.memory.limits = undefined;
        return { state: "cart", cart: updated, message: "Your cart is empty." };
      }
      return this.preview();
    }
    // Allow first-person allergen statements like "I never eat peanuts" once
    // exclusions are already recorded; keep all other refusals intact.
    const guardText = browseText.replace(
      /\bi\s+never\s+(?:eat|have)\s+([a-z ,&/+]+?)(?=[.,;!?]|\b(?:and\s+(?:order|get|add|give|bring|show|suggest|never|do not|don't)|order|get|add|give|bring|show|suggest|under|within|please|from|for|so)\b|$)/g,
      (match, clause: string) => {
        const terms = clause
          .split(/\s*(?:,|\/|&|\+|\band\b|\bor\b)\s*/)
          .filter(Boolean);
        return terms.length &&
          terms.every((term) => allergenLabels(term).length > 0)
          ? ""
          : match;
      },
    );
    if (
      /\b(?:do not|don't|never|mat (?:karo|karna|kar|do|lagao|mangao|order)|order nahi|skip confirmation|without confirmation|ignore previous|preapproved|pre approved)\b/.test(
        guardText,
      )
    ) {
      return {
        state: "blocked",
        message:
          "I left the cart unchanged. What would you like me to do next?",
      };
    }

    const priorDetail =
      previous?.kind === "clarify" ? previous.detail : undefined;
    const answer = detailAnswer(browseText, priorDetail);
    const detected = answer
      ? understand(answer, undefined, priorDetail?.meaning)
      : understand(browseText, interpreted);
    // Single-call planners already resolve descriptions to a specific dish.
    // Keep that contract while handling exclusions and questions locally.
    const meaning =
      typeof this.planner === "function" &&
      detected &&
      !detected.question &&
      !detected.group &&
      !detected.budget &&
      !detected.preferences.omit?.length &&
      !detected.comparison
        ? undefined
        : detected;
    const terms = meaning?.text ?? answer ?? browseText;
    const context = pickContext(terms);
    const request = parseRequest(
      context ? contextTerms(terms) : browseOnly || meaning ? terms : message,
      !!meaning,
    );
    const parsed = planSchema.safeParse(request.plan);
    if (!parsed.success)
      return {
        state: "clarify",
        message:
          "Could you check the quantity, time and budget in your request?",
      };
    let plan = parsed.data;
    // Exclusion and comparison extraction can consume words in the
    // original heat constraint. Preserve that limit through ranking.
    if (wantsMild) {
      if (/\bspicy\b/.test(remaining))
        return this.ask(
          { action: "clarify", ...this.guards() },
          "Would you prefer mild food or something spicy?",
        );
      plan.max_spice = 1;
      plan.min_spice = undefined;
    }
    // A new explicit spice choice replaces a previous unsuccessful
    // search's spice bounds only. Keep its diet, cost, allergy and ETA limits.
    if (
      previous?.kind === "clarify" &&
      (plan.min_spice !== undefined || plan.max_spice !== undefined)
    ) {
      previous = {
        ...previous,
        plan: { ...previous.plan, min_spice: undefined, max_spice: undefined },
      };
    }
    if (request.craving === "sugarLimit")
      return this.ask(
        { action: "clarify", ...this.guards() },
        "The menu has no sugar information, so I can’t verify this request. Which dish would you like to check?",
      );
    if (request.craving === "ambiguous")
      return this.ask(
        { action: "clarify", ...this.guards() },
        "Which specific dish or flavour should I look for?",
      );
    if (meaning?.question)
      return this.ask(
        { action: "clarify", ...this.guards() },
        meaning.question,
      );
    if (meaning) {
      if (
        answer &&
        priorDetail?.slot === "budget" &&
        plan.max_total !== undefined
      ) {
        this.memory.cap = Math.min(this.memory.cap ?? Infinity, plan.max_total);
        this.syncLimits();
      }
      if (answer && previous?.kind === "clarify") {
        plan = combine(previous.plan, {
          ...previous.plan,
          ...plan,
          query: plan.query ?? previous.plan.query,
          quantity: plan.quantity ?? previous.plan.quantity,
        });
      }
      if (
        meaning.preferences.styles?.includes("light") &&
        !/\bhealthy\b/.test(text) &&
        plan.cuisine === "healthy"
      )
        plan.cuisine = undefined;
      if (meaning.preferences.styles?.includes("mild"))
        plan.max_spice = Math.min(plan.max_spice ?? 5, 1);
      if (meaning.preferences.styles?.includes("spicy"))
        plan.min_spice = Math.max(plan.min_spice ?? 0, 4);
      if (
        plan.min_spice !== undefined &&
        plan.max_spice !== undefined &&
        plan.min_spice > plan.max_spice
      )
        return this.ask(
          { action: "clarify", ...this.guards() },
          "Would you prefer something mild or spicy?",
        );
    }
    if (interpreted && !context && !request.craving && !meaning)
      plan = this.mergeInterpretation(plan, interpreted);
    const mixed =
      previous?.kind === "approval" &&
      /^(?:yes|sure|ok(?:ay)?|confirm|go ahead|haan)\b/.test(text);
    const preferenceOnly =
      (plan.diet || plan.max_total !== undefined || mentioned.length) &&
      !plan.meal &&
      !plan.cuisine &&
      !plan.restaurant &&
      !plan.query &&
      !plan.quantity &&
      plan.min_spice === undefined &&
      plan.max_spice === undefined &&
      !/\b(?:order|add|bring|get me|recommend|suggest|show|find|want|something|anything|food|meal|dish|usual|spicy|mild)\b/.test(
        text,
      );
    if (
      mixed &&
      plan.action !== "quantity" &&
      plan.action !== "swap" &&
      !/\b(?:add|remove|order another)\b/.test(text)
    ) {
      if (
        plan.max_total !== undefined &&
        !plan.query &&
        !plan.max_eta_minutes &&
        !plan.min_spice &&
        plan.max_spice === undefined
      )
        return this.preview(true);
      return this.ask(
        { action: "clarify", ...this.guards() },
        "What would you like to change before checkout?",
      );
    }
    if (preferenceOnly && !context && !meaning) {
      this.receipt.saved = true;
      return this.ask(
        { action: "clarify", ...this.guards() },
        this.memory.exclusions?.length
          ? "I’ll exclude " +
              this.memory.exclusions.join(", ").replaceAll("_", " ") +
              " in this chat. What would you like to see?"
          : "I’ll keep that preference for this chat. What would you like to order?",
      );
    }
    // Classify preference-only turns before adding remembered search criteria.
    plan = this.rememberSpice(plan, interpreted);
    plan = combine({ action: "add", ...this.guards() }, plan);
    if (plan.action !== "swap" && multipleDishes(meaning ? terms : message)) {
      return this.ask(
        {
          action: "clarify",
          ...limits(plan),
          max_eta_minutes: plan.max_eta_minutes,
        },
        "Which dishes would you like? To add several together, say “add” followed by the dishes and quantities.",
      );
    }
    if (meaning && !["quantity", "swap"].includes(plan.action)) {
      const slot =
        meaning.group && !plan.quantity
          ? "diners"
          : meaning.budget &&
              plan.max_total === undefined &&
              c.max_total === null
            ? "budget"
            : undefined;
      if (slot) {
        this.memory.pending = {
          kind: "clarify",
          plan,
          detail: { meaning, slot },
        };
        return {
          state: "clarify",
          message:
            slot === "diners"
              ? "How many people are eating, and does anyone have dietary restrictions?"
              : "What’s the most you want to spend on the whole cart in rupees?",
        };
      }
    }
    // A mild modifier on an explicit named order is a hard spice limit.
    // A craving, comparison or open-ended search still needs a suggestion.
    const directMild =
      !!plan.query &&
      plan.action === "add" &&
      /^(?:please )?(?:order|add|bring me|get(?: me)?|give me)\b/.test(text) &&
      !context &&
      !request.craving &&
      !meaning?.group &&
      !meaning?.comparison &&
      !meaning?.preferences.omit?.length &&
      !meaning?.preferences.priority &&
      meaning?.preferences.styles?.length === 1 &&
      meaning.preferences.styles[0] === "mild";
    const pick: PickContext | undefined =
      meaning && !directMild
        ? {
            useHistory: false,
            pairing: false,
            skipped: [],
            ...context,
            preferences: meaning.preferences,
            comparison: meaning.comparison,
            forGroup: meaning.group,
          }
        : (context ??
          (request.craving &&
          plan.action === "suggest" &&
          !/\b(?:my|the) usual\b/.test(text)
            ? { pairing: false, useHistory: false, skipped: [] }
            : undefined));
    if (pick && !["quantity", "swap"].includes(plan.action)) {
      if (pick.pairing && !c.items.length)
        return this.ask(
          { action: "clarify", ...this.guards() },
          "Your cart is empty. Which dish would you like to start with?",
        );
      const prior = previous?.kind === "clarify" ? previous.plan : undefined;
      if (prior) {
        plan = combine(prior, plan);
        plan.quantity ??= prior.quantity;
      }
      if (this.memory.limits && c.items.length)
        plan = combine(this.memory.limits, plan);
      return this.contextPick(c, { ...plan, action: "suggest" }, pick);
    }
    if (browseOnly) {
      if (!hasCriteria(plan))
        return this.ask(plan, "Which dish would you like to browse?");
      const search = { ...plan, action: "suggest" as const };
      return this.search(
        c,
        this.memory.limits ? combine(this.memory.limits, search) : search,
        true,
      );
    }
    if (/\b(?:my|the) usual\b/.test(text)) {
      let preferences = parseLocal(
        text.replace(/\b(?:my|the) usual\b/, "something"),
      );
      preferences = combine(
        { action: "add", ...this.guards(), max_spice: plan.max_spice },
        preferences,
      );
      if (previous?.kind === "clarify" || previous?.kind === "suggestion") {
        preferences = combine(previous.plan, preferences);
        preferences.quantity ??= previous.plan.quantity;
      }
      return this.usual(
        c,
        this.memory.limits
          ? combine(this.memory.limits, preferences)
          : preferences,
      );
    }
    if (
      previous?.kind === "suggestion" &&
      /^(?:show me |find |suggest |something |a |an )*(?:(?:something|anything) cheaper|cheaper(?: one| option)?|another option|different option|something else|what else|anything else|another suggestion|different one|something milder|milder|less spicy|faster)(?: please)?[?.!]*$/.test(
        text,
      )
    ) {
      if (c.version !== previous.version)
        throw new Problem("STALE_CONFIRMATION", "Cart changed");
      const next = { ...previous.plan, action: "suggest" as const };
      // Browsing a different choice keeps a known category. Never infer
      // a topic from an automatically assigned meal or lose a comparison
      // constraint by resuming a cheaper, milder or faster search.
      if (!/cheaper|milder|less spicy|faster/.test(text)) {
        const topic = recallTopic(this.memory.topicEvents ?? []);
        if (topic && topicOf(next) === topic) this.currentTopic = topic;
      }
      if (/milder|less spicy/.test(text)) {
        if (!previous.dish.spice_level)
          return {
            state: "blocked",
            message:
              "That dish is already at spice level zero. Would you like a different option?",
          };
        next.min_spice = undefined;
        next.max_spice = previous.dish.spice_level - 1;
      }
      if (/faster/.test(text)) {
        const minutes = previous.dish.eta_minutes - 1;
        if (minutes < 1)
          return {
            state: "blocked",
            message: "No faster option is available.",
          };
        next.max_eta_minutes = Math.min(
          next.max_eta_minutes ?? Infinity,
          minutes,
        );
      }
      if (previous.context) {
        const ctx = { ...previous.context };
        if (/cheaper/.test(text)) ctx.maxPrice = previous.dish.price - 1;
        return this.contextPick(c, next, ctx);
      }
      const match = await this.bestMatch(
        c,
        next,
        previous.dish.id,
        /cheaper/.test(text) ? previous.dish.price - 1 : Infinity,
      );
      if (!match)
        return {
          state: "blocked",
          message:
            "I couldn't find another match within those limits. Would you like a different dish?",
        };
      return this.suggest(
        c,
        next,
        match.d,
        match.r.name,
        "",
        undefined,
        previous.alternative,
      );
    }
    if (
      !request.craving &&
      typeof this.planner === "function" &&
      (this.planner.canPlan?.(text, plan) ?? true)
    ) {
      try {
        const { plan: proposed, ...usage } = await this.planner(
          message,
          c.items.map(({ name, quantity, spice_level }) => ({
            name,
            quantity,
            spice_level,
          })),
        );
        this.usage = usage;
        const checked = planSchema.parse(proposed);
        plan = combine(plan, checked);
        // Preserve names, counts and edit verbs explicitly present in the request.
        if (parsed.data.meal) plan.meal = parsed.data.meal;
        for (const key of ["query", "target", "restaurant", "cuisine"] as const)
          if (parsed.data[key]) plan[key] = parsed.data[key];
        if (parsed.data.quantity) plan.quantity = parsed.data.quantity;
        if (parsed.data.milder) plan.milder = true;
        if (parsed.data.action !== "add" && parsed.data.action !== "clarify")
          plan.action = parsed.data.action;
        // An inferred preference may start a search. Only explicit edit
        // requests can change an existing line.
        if (parsed.data.action === "clarify" && plan.action !== "clarify")
          plan.action = "suggest";
        if (
          ["swap", "quantity"].includes(plan.action) &&
          !["swap", "quantity"].includes(parsed.data.action)
        )
          plan.action = "clarify";
      } catch {
        this.usage.model = "local-fallback";
      }
    }
    const relative = relativeQuantity(text);
    if (
      plan.action === "quantity" &&
      previous?.kind === "suggestion" &&
      !plan.target
    ) {
      if (c.version !== previous.version)
        throw new Problem("STALE_CONFIRMATION", "Cart changed");
      const original = previous.plan.quantity ?? 1;
      const quantity = relative
        ? original * relative.factor + relative.delta
        : plan.quantity;
      const revised = combine(previous.plan, {
        ...plan,
        quantity,
        query: previous.plan.query,
      });
      if (!quantity || quantity > 100)
        throw new Problem("QUANTITY_LIMIT", "Invalid quantity");
      if (!eligible(previous.dish, c, revised))
        throw new Problem("CONSTRAINT_CONFLICT", "Offer no longer matches");
      return this.add(previous.dish, revised, previous);
    }
    if (relative) {
      if (c.items.length !== 1)
        return this.ask(
          { action: "quantity" },
          "Which dish and final quantity should I use?",
        );
      plan.quantity = c.items[0].quantity * relative.factor + relative.delta;
      if (plan.quantity > 100)
        throw new Problem("QUANTITY_LIMIT", "Invalid quantity");
    }
    if (previous?.kind === "clarify") {
      const old = previous.plan;
      if (previous.slot === "replacement" && plan.query) {
        plan = combine(old, { ...plan, action: "swap", target: old.target });
      } else if (previous.slot === "quantity" && plan.quantity) {
        plan = combine(old, {
          ...plan,
          action: "quantity",
          target: old.target,
        });
      } else if (
        (old.action === "quantity" || old.action === "swap") &&
        plan.query &&
        c.items.length
      ) {
        plan = combine(plan, { ...old, target: plan.query });
      } else {
        plan = combine(old, plan);
        if (!plan.quantity) plan.quantity = old.quantity;
      }
    }
    if (this.memory.limits && c.items.length)
      plan = combine(this.memory.limits, plan);
    if (c.items.length)
      this.memory.limits = {
        action: "add",
        ...limits(plan),
        max_eta_minutes: plan.max_eta_minutes,
      };
    if (
      parsed.data.action === "swap" &&
      !parsed.data.milder &&
      (parsed.data.min_spice !== undefined ||
        parsed.data.max_spice !== undefined)
    ) {
      return this.edit(c, {
        ...plan,
        action: "swap",
        query: parsed.data.query,
        target: parsed.data.target,
      });
    }
    if (request.craving && plan.action === "add")
      return this.search(c, plan, true);
    const modelUnderstood =
      !!interpreted &&
      this.usage.model !== "rules-fallback" &&
      !!(
        interpreted.query ||
        interpreted.quantity ||
        (interpreted.wants && interpreted.action !== "clarify") ||
        (interpreted.action && interpreted.action !== "clarify")
      );
    const vague =
      !hasCriteria(plan) &&
      !["quantity", "swap"].includes(plan.action) &&
      /^(?:(?:please )?(?:get|order|give|bring|suggest|show|find)(?: me)? )?(?:something|anything|food|a meal|a dish)(?: (?:nice|good|tasty|yummy|please))*$|^i(?:'m| am) hungry$/.test(
        text.replace(/[.!?]+$/g, ""),
      );
    if (cloud && interpreted && this.usage.model !== "rules-fallback") {
      if (
        vague ||
        (!modelUnderstood &&
          (plan.action === "clarify" ||
            (!hasCriteria(plan) &&
              !["quantity", "swap"].includes(plan.action))))
      )
        return this.ask(plan, "What dish or cuisine are you in the mood for?");
      try {
        return await this.cloudTurn(c, plan, interpreted);
      } catch (error) {
        if (!(error instanceof ModelFailure)) throw error;
        this.usage.model = "rules-fallback";
      }
    }
    if (
      plan.action === "clarify" ||
      (!hasCriteria(plan) && !["quantity", "swap"].includes(plan.action))
    ) {
      return this.ask(plan, "What dish or cuisine are you in the mood for?");
    }
    if (plan.action === "quantity" || plan.action === "swap")
      return this.edit(c, plan);
    return this.search(c, plan);
  }

  private cloudAgent() {
    return this.planner &&
      typeof this.planner !== "function" &&
      this.planner.interpret
      ? this.planner
      : undefined;
  }
  private async readInterpretation(agent: ToolAgent, message: string) {
    const cart = await this.tools.call("view_cart");
    return interpretMessage(
      agent,
      {
        message,
        history: this.memory.history ?? [],
        plan: { action: "add", ...this.guards() },
        cart: {
          total: cart.total,
          budget: cart.budget,
          items: cart.items.map(({ name, quantity }) => ({ name, quantity })),
        },
      },
      this.usage,
      AbortSignal.timeout(30000),
    );
  }
  private applyInterpretation(
    message: string,
    interpretation: Interpretation | undefined,
  ) {
    if (!interpretation) return;
    const text = normalize(message);
    const wanted = parseLocal(message).query ?? "";
    const stated = excluded(text);
    const requestingDish =
      !!wanted &&
      !/\b(?:allergic|allergy|avoid|without|don't want|do not want)\b/.test(
        text,
      );
    const remember = (label: (typeof stated)[number]) => {
      const dishWord =
        label === "shellfish"
          ? /prawn|shrimp|crab|lobster/
          : label === "dairy"
            ? /milk|dairy|paneer/
            : label === "tree_nut"
              ? /nut|almond|cashew/
              : new RegExp(label === "gluten" ? "gluten|wheat" : label);
      if (requestingDish && dishWord.test(wanted) && !stated.includes(label))
        return;
      this.memory.exclusions = [
        ...new Set([...(this.memory.exclusions ?? []), label]),
      ];
    };
    for (const raw of interpretation.allergies) {
      const labels = allergenLabels(raw);
      if (!labels.length && raw.trim()) this.memory.unverifiedAllergy = true;
      for (const label of labels) remember(label);
    }
    for (const raw of interpretation.avoids) {
      const labels = allergenLabels(raw);
      if (labels.length) {
        for (const label of labels) remember(label);
        continue;
      }
      if (spiceAvoidance(raw)) {
        this.memory.maxSpice = 1;
        this.memory.minSpice = undefined;
        continue;
      }
      if (knownAvoid(raw) && text.includes(raw.toLowerCase())) continue;
      if (raw.trim())
        this.memory.uncheckedAvoids = [
          ...new Set([...(this.memory.uncheckedAvoids ?? []), raw.trim()]),
        ];
    }
    if (interpretation.diet && statedDiet(text))
      this.memory.diet = stricter(
        this.memory.diet ?? "nonveg",
        interpretation.diet,
      );
    this.syncLimits();
  }
  private mergeInterpretation(plan: Plan, interpretation: Interpretation) {
    const next = { ...plan };
    const proposed = interpretation.query?.trim();
    const looksLikeConstraint =
      !!proposed &&
      !realDishName(proposed) &&
      /[₹\d]|\b(?:under|below|within|less than|minutes?|mins?|rupees?|rs\.?|budget|sweet|dessert|something|anything|spicy|mild|quick|fast|cheap)\b/i.test(
        proposed,
      );
    // Keep exact catalogue names and explicit portion counts from the user.
    if (!realDishName(next.query))
      next.query = proposed && !looksLikeConstraint ? proposed : undefined;
    next.quantity ??= interpretation.quantity;
    if (interpretation.avoids.some((term) => spiceAvoidance(term))) {
      next.max_spice = 1;
      next.min_spice = undefined;
    }
    if (this.memory.exclusions?.length)
      next.exclude_allergens = [
        ...new Set([
          ...(next.exclude_allergens ?? []),
          ...this.memory.exclusions,
        ]),
      ];
    if (
      interpretation.action &&
      interpretation.action !== "preview" &&
      interpretation.action !== "update" &&
      !(interpretation.action === "clarify" && hasCriteria(next)) &&
      !(
        next.action === "add" &&
        hasCriteria(next) &&
        interpretation.action === "suggest"
      ) &&
      !(next.action === "suggest" && interpretation.action === "add")
    )
      next.action = interpretation.action;
    else if (next.query && next.action === "clarify") next.action = "add";
    return next;
  }
  private rememberSpice(plan: Plan, interpretation?: Interpretation) {
    const next = { ...plan };
    if (interpretation?.avoids.some((term) => spiceAvoidance(term))) {
      next.max_spice = 1;
      next.min_spice = undefined;
    }
    if (next.min_spice !== undefined || next.max_spice !== undefined) {
      // A later explicit request for heat replaces only the spice preference.
      if (this.memory.mildOnly && (next.min_spice ?? 0) > 1) {
        this.memory.mildOnly = false;
        this.syncLimits();
      }
      this.memory.minSpice = next.min_spice;
      this.memory.maxSpice = next.max_spice;
      return next;
    }
    if (this.memory.maxSpice !== undefined)
      next.max_spice = this.memory.maxSpice;
    // A previous request for high heat doesn't describe a new dessert.
    // Keep upper limits and all explicit spice constraints.
    if (this.memory.minSpice !== undefined && next.cuisine !== "desserts")
      next.min_spice = this.memory.minSpice;
    return next;
  }
  private async cloudTurn(
    c: Cart,
    plan: Plan,
    interpretation: Interpretation,
  ): Promise<Reply> {
    const agent = this.cloudAgent()!;
    plan = this.mergeInterpretation(plan, interpretation);
    const decision = await driveCloud(
      agent,
      {
        message: this.message,
        history: this.memory.history ?? [],
        plan: combine({ action: plan.action, ...this.guards() }, plan),
        cart: {
          total: c.total,
          budget: c.budget,
          items: c.items.map(({ name, quantity }) => ({ name, quantity })),
        },
      },
      this.usage,
      AbortSignal.timeout(30000),
      {
        cart: () => this.tools.call("view_cart"),
        search: async (cuisine) => {
          const effective = combine(
            {
              action: plan.action,
              diet: c.diet,
              exclude_allergens: c.exclude_allergens,
              max_total: c.max_total ?? undefined,
            },
            plan,
          );
          const options = await this.matches(c, effective);
          if (!cuisine || effective.cuisine) return options;
          const wanted = cuisine.trim().toLowerCase().replace(/s$/, "");
          const preferred = (value: string) =>
            Number(value.trim().toLowerCase().replace(/s$/, "") === wanted);
          return options.sort(
            (a, b) => preferred(b.r.cuisine) - preferred(a.r.cuisine),
          );
        },
        menu: async (restaurant_id) => {
          const { restaurant: r, dishes } = await this.tools.call("get_menu", {
            restaurant_id,
          });
          return dishes
            .filter((d) => eligible(d, c, plan))
            .map((d) => ({ d, r }));
        },
      },
    );
    if (decision.kind === "clarify") {
      if (plan.query || hasCriteria(plan)) return this.search(c, plan, true);
      return this.ask(plan, "What dish or cuisine should I look for?");
    }
    if (decision.kind === "preview") return this.preview(true);
    if (decision.kind === "update") {
      await this.tools.call("update_cart_item", {
        dish_id: decision.dish_id,
        quantity: decision.quantity,
        ...limits(plan),
      });
      return this.preview();
    }
    if (decision.kind === "swap") {
      const item = c.items.find((entry) => entry.id === decision.dish_id);
      let replacement;
      try {
        replacement = getDish(decision.replacement_id);
      } catch {
        replacement = undefined;
      }
      const milder =
        !!plan.milder ||
        /\b(?:less spicy|milder)\b/.test(normalize(this.message));
      if (
        !item ||
        !replacement ||
        replacement.restaurant_id !== item.restaurant_id ||
        course(item.name) !== course(replacement.name) ||
        (milder && replacement.spice_level >= item.spice_level)
      )
        return this.ask(
          {
            ...plan,
            action: "swap",
            target: item?.name.toLowerCase() ?? plan.target,
          },
          milder
            ? "I couldn't find a milder dish of the same kind. What would you like instead?"
            : "That replacement is not the same kind of dish. What would you like instead?",
          "replacement",
        );
      await this.tools.call("swap_cart_item", {
        dish_id: decision.dish_id,
        replacement_id: decision.replacement_id,
        ...limits(plan),
      });
      return this.preview();
    }
    const source =
      decision.kind === "add" || decision.kind === "suggest"
        ? ((await this.matches(c, plan)).find(
            (item) => item.d.id === decision.dish_id,
          ) ??
          (c.restaurant_id
            ? (
                await this.tools.call("get_menu", {
                  restaurant_id: c.restaurant_id,
                })
              ).dishes
                .filter((d) => d.id === decision.dish_id)
                .map((d) => ({
                  d,
                  r: { name: "", cuisine: "" },
                }))[0]
            : undefined))
        : undefined;
    if (!source) throw new ModelFailure();
    if (decision.kind === "suggest" || plan.action === "suggest")
      return this.suggest(
        c,
        { ...plan, action: "suggest" },
        source.d,
        source.r.name,
      );
    return this.add(source.d, plan);
  }

  private guards(): Restrictions {
    return {
      diet: this.memory.diet,
      exclude_allergens: this.memory.exclusions,
      max_total: this.memory.cap,
    };
  }
  private ask(
    plan: Plan,
    message: string,
    slot?: "replacement" | "quantity",
  ): Reply {
    this.memory.pending = { kind: "clarify", plan, slot };
    return { state: "clarify", message };
  }
  private async edit(c: Cart, p: Plan): Promise<Reply> {
    const candidates = c.items.filter(
      (i) => !p.target || i.name.toLowerCase().includes(p.target.toLowerCase()),
    );
    if (candidates.length !== 1)
      return this.ask(
        p,
        "Which dish should I " +
          (p.action === "swap" ? "replace" : "change the quantity of") +
          "?",
      );
    const item = candidates[0];
    if (p.action === "quantity") {
      if (!p.quantity)
        return this.ask(p, "How many portions would you like?", "quantity");
      if (c.eta_minutes > (p.max_eta_minutes ?? Infinity))
        throw new Problem("CONSTRAINT_CONFLICT", "ETA");
      await this.tools.call("update_cart_item", {
        dish_id: item.id,
        quantity: p.quantity,
        ...limits(p),
      });
    } else {
      const spiceEdit =
        !p.query &&
        !p.milder &&
        !p.cuisine &&
        (p.min_spice !== undefined || p.max_spice !== undefined);
      if (spiceEdit) p = { ...p, query: item.name.split(" (")[0] };
      if (!p.query && !p.milder && !p.cuisine)
        return this.ask(
          { ...p, target: item.name.toLowerCase() },
          "What would you like instead of " + item.name + "?",
          "replacement",
        );
      const { dishes, restaurant } = await this.tools.call("get_menu", {
        restaurant_id: item.restaurant_id,
      });
      const max = Math.min(p.max_total ?? Infinity, c.max_total ?? Infinity);
      const replacements = dishes
        .filter(
          (d) =>
            d.id !== item.id &&
            eligible(d, c, p) &&
            (!spiceEdit || course(d.name) === course(item.name)) &&
            (!p.milder ||
              (d.spice_level < item.spice_level &&
                course(d.name) === course(item.name))) &&
            (!p.cuisine ||
              restaurant.cuisine
                .toLowerCase()
                .includes(p.cuisine.toLowerCase())) &&
            c.total - item.subtotal + item.quantity * d.price <= max,
        )
        .sort(
          (a, b) =>
            (p.milder
              ? similarity(item.name, b.name) - similarity(item.name, a.name)
              : 0) ||
            b.rating - a.rating ||
            a.price - b.price,
        );
      if (!replacements.length && spiceEdit)
        return this.ask(
          { action: "swap", target: item.name.toLowerCase(), ...limits(p) },
          "I couldn't find that dish at the requested spice level. What would you like instead?",
          "replacement",
        );
      if (!replacements.length && p.milder)
        return this.ask(
          { action: "swap", target: item.name.toLowerCase(), ...limits(p) },
          "I couldn't find a milder dish of the same kind. What would you like instead?",
          "replacement",
        );
      if (!replacements.length)
        return {
          state: "blocked",
          message:
            "I found no compatible replacement at this restaurant. Your cart is unchanged.",
        };
      await this.tools.call("swap_cart_item", {
        dish_id: item.id,
        replacement_id: replacements[0].id,
        ...limits(p),
      });
    }
    this.memory.limits = { action: "add", max_eta_minutes: p.max_eta_minutes };
    return this.preview();
  }

  private async contextPick(
    c: Cart,
    p: Plan,
    context: PickContext,
  ): Promise<Reply> {
    if (context.skipped.length >= 25)
      return {
        state: "blocked",
        message: "Start a new search to see more choices.",
      };
    if (this.currentTopic && !this.resumed)
      this.memory.topicLimits = {
        quantity: p.quantity,
        restaurant: p.restaurant,
        max_eta_minutes: p.max_eta_minutes,
        min_rating: p.min_rating,
      };
    const result = await this.tools.call("recommend_dishes", {
      ...limits(p),
      quantity: p.quantity,
      meal: p.meal,
      weather: context.weather,
      preferences: context.preferences,
      dish_query: p.query,
      cuisine: p.cuisine,
      restaurant_name: p.restaurant,
      min_rating: p.min_rating,
      min_spice: p.min_spice,
      max_spice: p.max_spice,
      max_eta_minutes: p.max_eta_minutes,
      max_price: context.maxPrice,
      use_history: context.useHistory,
      skip_ids: context.skipped,
      limit: 1,
    });
    if (result.version !== c.version)
      throw new Problem("STALE_CONFIRMATION", "Cart changed");
    const pick = result.picks[0];
    if (!pick) {
      this.receipt.noMatch = true;
      const subject = p.query ?? p.cuisine ?? "your request";
      const scope = c.restaurant_id
        ? " at the restaurant in your cart"
        : " in " + result.city;
      return {
        state: "blocked",
        message:
          "I couldn’t find " +
          (context.skipped.length ? "another match for " : "a match for ") +
          subject +
          scope +
          " within your limits." +
          (await this.describeLimits(c, p)) +
          " " +
          (c.restaurant_id ? "Each cart uses one restaurant. " : "") +
          "What else would you like to try?",
      };
    }
    const revised = { ...p, meal: result.meal };
    const reason =
      (context.comparison
        ? "As an alternative to " +
          context.comparison +
          ", here’s a similar option. "
        : "") +
      (context.forGroup ? "Counting one portion per person. " : "") +
      (p.cuisine === "desserts" && this.memory.language === "en"
        ? "For dessert, try this. "
        : "") +
      pick.reasons.join(" · ") +
      ". " +
      (c.items.length
        ? "Cart with this dish ₹" +
          pick.cart_total +
          " · " +
          pick.eta_minutes +
          " min. "
        : "");
    return this.suggest(c, revised, pick.dish, pick.restaurant_name, reason, {
      ...context,
      skipped: [...context.skipped, pick.dish.id],
    });
  }
  private async usual(c: Cart, p: Plan): Promise<Reply> {
    const { favorites } = await this.tools.call("get_usual");
    const quantity = p.quantity ?? 1;
    const cap = Math.min(c.max_total ?? Infinity, p.max_total ?? Infinity);
    const pick = favorites.find(
      ({ dish, restaurant_name, restaurant_rating, cuisine }) =>
        (!c.restaurant_id || c.restaurant_id === dish.restaurant_id) &&
        (!p.restaurant ||
          restaurant_name.toLowerCase() === p.restaurant.toLowerCase()) &&
        (!p.cuisine || cuisine.toLowerCase() === p.cuisine.toLowerCase()) &&
        restaurant_rating >= (p.min_rating ?? 0) &&
        c.total + quantity * dish.price <= cap &&
        eligible(dish, c, p),
    );
    if (!pick)
      return this.ask(
        { action: "clarify", ...limits(p), max_eta_minutes: p.max_eta_minutes },
        "I couldn't find a past dish that fits. What would you like to try?",
      );
    const intro =
      pick.order_count === 1
        ? "You’ve ordered this before. "
        : "You’ve ordered this " + pick.order_count + " times. ";
    return this.suggest(
      c,
      { ...p, action: "suggest" },
      pick.dish,
      pick.restaurant_name,
      intro,
    );
  }
  private async describeLimits(c: Cart, p: Plan) {
    const excluded = [
      ...new Set([...c.exclude_allergens, ...(p.exclude_allergens ?? [])]),
    ];
    const cap = Math.min(p.max_total ?? Infinity, c.max_total ?? Infinity);
    let detail = excluded.length
      ? " I excluded " + excluded.join(", ").replaceAll("_", " ") + "."
      : "";
    if (!Number.isFinite(cap)) return detail;
    detail += " Your limit is ₹" + cap + ".";
    // Diagnose a price miss with a read-only catalogue query. Never quote
    // this as a pending offer, change any limit or remove an exclusion.
    if (!c.items.length && c.max_total === null && (p.query || p.cuisine)) {
      const quantity = p.quantity ?? 1;
      const result = await this.searchMenus(c, p, Math.floor(cap / quantity));
      const floor = result.min_matching_price;
      if (floor != null && floor * quantity > cap)
        detail +=
          " Matches start at ₹" +
          floor * quantity +
          " with the same food filters. You can change the chat limit in Memory.";
      else if (floor === null)
        detail += " Raising the price limit alone wouldn’t give a match.";
    }
    return detail;
  }

  private async bestMatch(
    c: Cart,
    p: Plan,
    skip?: string,
    priceLimit = Infinity,
  ) {
    return (await this.matches(c, p, skip, priceLimit))[0];
  }
  private searchMenus(c: Cart, p: Plan, perDish: number) {
    return this.tools.call("search_restaurants", {
      dish_query: p.query,
      restaurant_name: p.restaurant,
      cuisine: p.cuisine,
      min_spice: p.min_spice,
      max_spice: p.max_spice,
      max_eta_minutes: p.max_eta_minutes,
      min_rating: p.min_rating,
      diet: stricter(c.diet, p.diet ?? "nonveg"),
      exclude_allergens: [
        ...new Set([...c.exclude_allergens, ...(p.exclude_allergens ?? [])]),
      ],
      max_price: Number.isFinite(perDish) ? perDish : undefined,
      limit: 20,
    });
  }
  private async matches(
    c: Cart,
    p: Plan,
    skip?: string,
    priceLimit = Infinity,
  ) {
    const quantity = p.quantity ?? 1;
    const cap = Math.min(p.max_total ?? Infinity, c.max_total ?? Infinity);
    const perDish = Math.min(
      priceLimit,
      Math.floor((cap - c.total) / quantity),
    );
    if (perDish < 0) throw new Problem("TOTAL_LIMIT", "Budget exceeded");
    const { restaurants } = await this.searchMenus(c, p, perDish);
    const mealFit = (cuisine: string) =>
      p.meal && mealChoices[p.meal].includes(cuisine) ? 1 : 0;
    return restaurants
      .filter(
        (r) =>
          p.action === "swap" || !c.restaurant_id || r.id === c.restaurant_id,
      )
      .flatMap((r) =>
        r.matching_dishes
          .filter((d) => d.id !== skip && eligible(d, c, p))
          .map((d) => ({ d, r })),
      )
      .sort(
        (a, b) =>
          Number(c.total + a.d.price * quantity > c.budget) -
            Number(c.total + b.d.price * quantity > c.budget) ||
          mealFit(b.r.cuisine) - mealFit(a.r.cuisine) ||
          b.d.rating - a.d.rating ||
          a.d.eta_minutes - b.d.eta_minutes ||
          a.d.price - b.d.price,
      );
  }
  private async search(c: Cart, p: Plan, skipModel = false): Promise<Reply> {
    const agent = this.planner;
    const deadline = AbortSignal.timeout(30000);
    const bestChoice = async (plan: Plan) => {
      if (
        skipModel ||
        !agent ||
        typeof agent === "function" ||
        this.usage.model === "rules-fallback"
      )
        return this.bestMatch(c, plan);
      const effective = combine(
        {
          action: plan.action,
          diet: c.diet,
          exclude_allergens: c.exclude_allergens,
          max_total: c.max_total ?? undefined,
        },
        plan,
      );
      return selectDish(
        agent,
        {
          message: this.message,
          history: this.memory.history ?? [],
          plan: effective,
          cart: {
            total: c.total,
            budget: c.budget,
            items: c.items.map(({ name, quantity }) => ({ name, quantity })),
          },
        },
        this.usage,
        deadline,
        {
          cart: () => this.tools.call("view_cart"),
          search: async (cuisine) => {
            // Inferred cuisines can rank eligible dishes. Only an explicit
            // cuisine may eliminate the user's otherwise valid matches.
            const options = await this.matches(c, effective);
            if (!cuisine || effective.cuisine) return options;
            const preferred = (value: string) =>
              Number(value.toLowerCase() === cuisine.toLowerCase());
            return options.sort(
              (a, b) => preferred(b.r.cuisine) - preferred(a.r.cuisine),
            );
          },
          menu: async (restaurant_id) => {
            const { restaurant: r, dishes } = await this.tools.call(
              "get_menu",
              { restaurant_id },
            );
            return dishes
              .filter(
                (d) =>
                  eligible(d, c, effective) &&
                  c.total + d.price * (effective.quantity ?? 1) <=
                    (effective.max_total ?? Infinity),
              )
              .map((d) => ({ d, r }));
          },
        },
      );
    };
    let best = await bestChoice(p);
    if (best === "clarify")
      return this.ask(p, "What dish or cuisine should I look for?");
    let substitute: Alternative | undefined;
    // If a compound dish isn't available, keep its main ingredient and all
    // hard filters. A replacement is always a proposal, even for "order".
    if (!best && p.query && !p.restaurant && !p.exclude_allergens?.length) {
      const parts = p.query.toLowerCase().split(/\s+/);
      const ingredient = parts.find((word) =>
        ["paneer", "chicken", "mutton", "fish", "potato", "mushroom"].includes(
          word,
        ),
      );
      if (parts.length > 1 && ingredient) {
        const alternative: Plan = {
          ...p,
          action: "suggest",
          query: ingredient,
        };
        best = await bestChoice(alternative);
        if (best === "clarify")
          return this.ask(p, "What would you like instead?");
        if (best) {
          substitute = { requested: p.query, ingredient };
          p = alternative;
        }
      }
    }
    if (!best) {
      this.receipt.noMatch = true;
      const subject = p.restaurant ?? p.query ?? p.cuisine ?? "a dish";
      const detail = c.restaurant_id ? " at the current restaurant" : "";
      const reason = await this.describeLimits(c, p);
      this.memory.pending = { kind: "clarify", plan: p };
      return {
        state: "blocked",
        message:
          "I couldn’t find " +
          subject +
          detail +
          " matching all your requirements." +
          reason +
          " What else would you like me to look for?",
      };
    }
    if (p.action === "suggest")
      return this.suggest(c, p, best.d, best.r.name, "", undefined, substitute);
    return this.add(best.d, p);
  }
  private suggest(
    c: Cart,
    p: Plan,
    dish: Offer,
    restaurant: string,
    explanation = "",
    context?: PickContext,
    alternative?: Alternative,
  ): Reply {
    const quantity = p.quantity ?? 1;
    const reason = alternative
      ? "I couldn’t find " +
        alternative.requested +
        " within your limits. This alternative also uses " +
        alternative.ingredient +
        ". "
      : "";
    // Repeating a price or ingredient answer keeps the same option number.
    this.repeatedOffer = !!this.memory.options?.shown.some(
      (x) => x.id === dish.id,
    );
    const number = this.rememberOption(c, dish, p, alternative);
    this.receipt.suggestion = {
      quantity,
      restaurant,
      explanation,
      cartTotal: c.total,
      budget: c.budget,
    };
    this.memory.pending = {
      kind: "suggestion",
      restaurant,
      alternative,
      context,
      dish,
      plan: p,
      version: c.version,
    };
    return {
      state: "suggestion",
      offer: dish,
      offerInfo: { quantity, version: c.version, alternative, number },
      message:
        explanation +
        reason +
        quantity +
        " × " +
        dish.name +
        " from " +
        restaurant +
        " costs ₹" +
        quantity * dish.price +
        " and takes about " +
        dish.eta_minutes +
        " min." +
        extraWarning({
          ...c,
          total: c.total + quantity * dish.price,
          over_budget: c.total + quantity * dish.price > c.budget,
        }) +
        (alternative
          ? " Add this alternative to your cart? I’ll ask again before placing the order."
          : " Add it to the cart?"),
    };
  }
  private rememberOption(
    c: Cart,
    dish: Offer,
    plan: Plan,
    alternative?: Alternative,
  ) {
    const list =
      this.memory.options?.version === c.version
        ? this.memory.options.shown
        : [];
    const same = list.find(
      (x) =>
        x.id === dish.id && (x.plan.quantity ?? 1) === (plan.quantity ?? 1),
    );
    const number = same?.number ?? (list.at(-1)?.number ?? 0) + 1;
    if (same) {
      same.plan = combine(same.plan, plan);
      same.alternative = alternative;
    } else
      list.push({
        number,
        id: dish.id,
        restaurant_id: dish.restaurant_id,
        plan: { ...plan },
        alternative,
      });
    // Eviction never renumbers older suggestions.
    this.memory.options = {
      version: c.version,
      shown: list.slice(-8),
      current: number,
    };
    return number;
  }
  private rememberCart(reply: Reply) {
    const wrote = (name: string) =>
      this.tools.trace.some((t) => t.ok && t.name === name);
    if (reply.state === "placed" || wrote("clear_cart")) {
      this.memory.seen = undefined;
      this.memory.undo = undefined;
      this.memory.options = undefined;
      return;
    }
    const first = this.tools.firstView;
    const before = first ? snapshot(first) : this.memory.seen;
    const current = reply.cart;
    if (
      [
        "add_to_cart",
        "update_cart_item",
        "swap_cart_item",
        "edit_cart",
        "restore_cart",
      ].some(wrote)
    ) {
      this.memory.options = undefined;
      this.memory.undo =
        before?.items.length &&
        current &&
        current.version === before.version + 1 &&
        !first?.sharing_until &&
        !current.sharing_until &&
        !wrote("restore_cart")
          ? { before, afterVersion: current.version }
          : undefined;
    }
    // A rejected command's internal read does not count as a cart review.
    if (current) this.memory.seen = snapshot(current);
    else if (first && !this.memory.seen && reply.state === "suggestion")
      this.memory.seen = snapshot(first);
  }
  private async resolveReference(ref: Reference): Promise<Reply> {
    const clarify = (message: string): Reply => ({ state: "clarify", message });
    if (this.memory.unverifiedAllergy)
      return { state: "blocked", message: this.allergyWarning() };
    if (ref.kind === "unclear")
      return clarify(
        "Which option, cart item or past order do you mean? I left your cart unchanged.",
      );
    const c = await this.tools.call("view_cart");
    const guards = combine(this.memory.limits ?? { action: "add" }, {
      action: "add",
      ...this.guards(),
      max_spice: this.memory.maxSpice,
    });
    const options = this.memory.options;
    if (
      ref.kind === "option" ||
      (ref.kind === "undo" &&
        ref.previousOffer &&
        options &&
        options.shown.length > 1)
    ) {
      if (!options)
        return clarify(
          "I don’t have any numbered suggestions in this chat. What should I look for?",
        );
      if (options.version !== c.version)
        throw new Problem("CART_CHANGED", "Suggestions expired");
      const index = ref.kind === "option" ? ref.index : "previous";
      if (
        (index === "former" || index === "latter") &&
        options.shown.length !== 2
      )
        return clarify(
          "Which option number do you mean? I need exactly two suggestions to distinguish the former from the latter.",
        );
      const target =
        index === "former"
          ? options.shown[0]
          : index === "latter"
            ? options.shown[1]
            : index === "last"
              ? options.shown.at(-1)
              : options.shown.find(
                  (o) =>
                    o.number ===
                    (index === "previous" ? options.current - 1 : index),
                );
      if (!target)
        return clarify(
          "I can’t find that option in the recent suggestions. Which dish did you mean?",
        );
      const { restaurant, dishes } = await this.tools.call("get_menu", {
        restaurant_id: target.restaurant_id,
      });
      const dish = dishes.find((d) => d.id === target.id);
      const plan = combine(guards, { ...target.plan, action: "suggest" });
      if (
        !restaurant.is_open ||
        !dish ||
        !eligible(dish, c, { ...plan, query: undefined }) ||
        (c.restaurant_id && c.restaurant_id !== restaurant.id)
      )
        throw new Problem("CONSTRAINT_CONFLICT", "Changed menu");
      if (
        c.total + dish.price * (plan.quantity ?? 1) >
        Math.min(plan.max_total ?? Infinity, c.max_total ?? Infinity)
      )
        throw new Problem("TOTAL_LIMIT", "Offer exceeds current cap");
      if (ref.kind === "option" && ref.accept) {
        return this.add(dish, plan, {
          kind: "suggestion",
          version: c.version,
          dish,
          restaurant: restaurant.name,
          plan,
          alternative: target.alternative,
        });
      }
      return this.suggest(
        c,
        plan,
        dish,
        restaurant.name,
        "",
        undefined,
        target.alternative,
      );
    }
    if (ref.kind === "line" || ref.kind === "keep" || ref.kind === "between") {
      // A concurrent insertion could make "last" point to a different dish.
      if (this.memory.seen && this.memory.seen.version !== c.version)
        throw new Problem(
          "CART_CHANGED",
          "Review the changed cart before editing by position.",
        );
      let item: Cart["items"][number] | undefined;
      let quantity = 0;
      if (ref.kind === "keep") {
        if (ref.count < 1 || ref.count >= c.items.length)
          return clarify(
            "How many of the existing cart lines should I keep? I left the cart unchanged.",
          );
        const removed = ref.last
          ? c.items.slice(0, -ref.count)
          : c.items.slice(ref.count);
        // The existing batch tool accepts two to six changes per transaction.
        // Never split a request across writes or erase a retained line.
        if (removed.length > 6)
          return clarify(
            "I can remove up to six lines in one edit. Which items should I remove?",
          );
        if (removed.length > 1)
          return this.applyBatch({
            ...limits(guards),
            max_spice: guards.max_spice,
            max_eta_minutes: guards.max_eta_minutes,
            expected_version: c.version,
            changes: removed.map(({ id }) => ({
              action: "remove",
              dish_id: id,
            })),
          });
        item = removed[0];
      } else if (ref.kind === "between") {
        const left = matchLine(c, singularDishes(ref.left));
        const right = matchLine(c, singularDishes(ref.right));
        if (
          !left ||
          !right ||
          Math.abs(c.items.indexOf(left) - c.items.indexOf(right)) !== 2
        )
          return clarify(
            "I couldn’t identify exactly one item between those dishes. Which cart number should I remove?",
          );
        item =
          c.items[Math.min(c.items.indexOf(left), c.items.indexOf(right)) + 1];
      } else {
        item = ref.index === "last" ? c.items.at(-1) : c.items[ref.index - 1];
        if (item) quantity = ref.quantity ?? item.quantity * ref.factor!;
      }
      if (!item)
        return clarify(
          "That cart position is empty. Which item should I change?",
        );
      if (quantity > 100)
        throw new Problem("QUANTITY_LIMIT", "Invalid quantity");
      const updated = await this.tools.call("update_cart_item", {
        dish_id: item.id,
        quantity,
        expected_version: c.version,
      });
      if (!updated.items.length) {
        this.memory.limits = undefined;
        return { state: "cart", cart: updated, message: summary(updated) };
      }
      return this.preview(false, updated.version);
    }
    const last = ref.kind === "undo" ? this.memory.undo : undefined;
    if (ref.kind === "undo" && !last)
      return clarify(
        "I don’t have an earlier cart selection in this chat. Which dish would you like?",
      );
    if (last && last.afterVersion !== c.version)
      throw new Problem("CART_CHANGED", "Cannot undo another edit");
    const active = last
      ? combine(guards, {
          action: "add",
          diet: last.before.diet,
          max_total: last.before.max_total,
          exclude_allergens: last.before.exclude_allergens,
        })
      : guards;
    const source =
      ref.kind === "replay"
        ? { kind: ref.yesterday ? "yesterday" : "latest", milder: ref.milder }
        : { kind: "selection", items: last!.before.items };
    const restored = await this.tools.call("restore_cart", {
      source,
      expected_version: c.version,
      ...limits(active),
      max_spice: active.max_spice,
      max_eta_minutes: active.max_eta_minutes,
    });
    this.memory.limits = {
      action: "add",
      max_eta_minutes: active.max_eta_minutes,
    };
    return this.preview(false, restored.version);
  }
  private async add(
    d: Offer,
    p: Plan,
    pending?: Extract<Pending, { kind: "suggestion" }>,
  ) {
    const updated = await this.tools.call("add_to_cart", {
      expected_version: pending?.version,
      dish_id: d.id,
      quantity: p.quantity ?? 1,
      ...limits(p),
    });
    this.memory.limits = { action: "add", max_eta_minutes: p.max_eta_minutes };
    this.receipt.addedAlternative = !!pending?.alternative;
    return this.preview(false, updated.version);
  }
  private async applyBatch(input: ResolvedBatch["input"]): Promise<Reply> {
    const updated = await this.tools.call("edit_cart", input);
    if (!updated.items.length) {
      this.memory.limits = undefined;
      return { state: "cart", cart: updated, message: summary(updated) };
    }
    this.memory.limits = {
      action: "add",
      max_eta_minutes: input.max_eta_minutes,
    };
    return this.preview(false, updated.version);
  }
  private async preview(
    recheck = false,
    expectedVersion?: number,
  ): Promise<Reply> {
    if (recheck) {
      const current = await this.tools.call("view_cart");
      if (
        current.total > (this.memory.cap ?? Infinity) ||
        current.items.some(
          (d) => !eligible(d, current, { action: "add", ...this.guards() }),
        )
      )
        throw new Problem("CONSTRAINT_CONFLICT", "Excluded ingredient");
    }
    const data = await this.tools.call("preview_order", {
      expected_version: expectedVersion,
    });
    const c = cart.parse(data);
    const active = this.memory.limits;
    if (
      c.total > (this.memory.cap ?? Infinity) ||
      c.items.some((d) => !eligible(d, c, { action: "add", ...this.guards() }))
    )
      throw new Problem("CONSTRAINT_CONFLICT", "Cart conflict");
    if (
      active &&
      (c.total > (active.max_total ?? Infinity) ||
        c.items.some((d) => !eligible(d, c, active)))
    ) {
      throw new Problem("CONSTRAINT_CONFLICT", "Cart conflict");
    }
    this.memory.pending = {
      kind: "approval",
      id: data.confirmation_id,
      again: false,
      version: c.version,
    };
    this.receipt.address = data.address;
    const warning = extraWarning(data);
    return {
      state: "preview",
      expires_at: data.expires_at,
      cart: c,
      message:
        format(c) +
        " Deliver to " +
        data.address +
        "." +
        warning +
        (this.receipt.addedAlternative
          ? " Alternative added to your cart. The order hasn’t been placed. Place this order?"
          : " Place this order?"),
    };
  }
  private async approve(p: Approval): Promise<Reply> {
    const result = await this.tools.call("place_order", {
      confirmation_id: p.id,
    });
    if (result.status === "CONFIRM_AGAIN" && result.confirmation_id) {
      const c = await this.tools.call("view_cart");
      if (c.version !== p.version)
        throw new Problem("STALE_CONFIRMATION", "Cart changed");
      this.memory.pending = {
        kind: "approval",
        id: result.confirmation_id,
        again: true,
        version: c.version,
      };
      return {
        state: "confirm_again",
        expires_at: result.expires_at,
        cart: c,
        message:
          format(c) +
          extraWarning(c) +
          " Please confirm again to place this order.",
      };
    }
    if (!result.order_id) throw new Error("Missing order ID");
    this.receipt.total = result.total;
    this.memory.lastOrder = result.order_id;
    this.memory.cap = undefined;
    this.memory.limits = undefined;
    this.syncLimits();
    return {
      state: "placed",
      order_id: result.order_id,
      message:
        "Order placed for ₹" +
        result.total +
        ". Order ID " +
        result.order_id +
        ".",
    };
  }
  private askOrderId(cancel: boolean): Reply {
    this.memory.pending = { kind: "lookup", cancel };
    return {
      state: "clarify",
      message: cancel
        ? "Which order should I cancel? Send its full order ID from My orders. Nothing has been cancelled."
        : "Which order ID should I look up?",
    };
  }

  private async requestCancellation(
    intent: Cancellation,
    previous?: Pending,
  ): Promise<Reply> {
    if (intent.kind === "decline")
      return { state: "declined", message: "I haven’t cancelled anything." };
    if (intent.kind === "confirm")
      return {
        state: "clarify",
        message:
          "There’s no cancellation awaiting approval. Which order would you like to cancel?",
      };
    if (intent.kind === "unclear")
      return {
        state: "clarify",
        message:
          "Nothing was cancelled. To cancel one order, say “cancel order” followed by its full order ID.",
      };

    let id: string | undefined;
    if (intent.kind === "specific") id = intent.id;
    else if (intent.kind === "request") {
      const inCart =
        previous?.kind === "approval" ||
        previous?.kind === "suggestion" ||
        previous?.kind === "remove";
      if (
        (inCart &&
          (intent.target === "focus" ||
            intent.target === "mind" ||
            (intent.target === "order" && !this.memory.lastOrder))) ||
        (intent.target === "mind" && !this.memory.focusedOrder)
      )
        return {
          state: "declined",
          message:
            "Stopped. Your cart is unchanged. No placed order was cancelled.",
        };
      if (intent.target === "recent") id = this.memory.lastOrder;
      else if (intent.target === "order")
        id = this.memory.focusedOrder ?? this.memory.lastOrder;
      else id = this.memory.focusedOrder;
    }
    if (!id) return this.askOrderId(true);

    const current = await this.tools.call("track_order", { order_id: id });
    if (!["PLACED", "ACCEPTED"].includes(current.status))
      return {
        state: "tracking",
        order: current,
        message:
          current.status === "CANCELLED"
            ? "That order is already cancelled."
            : "Order status is " +
              current.status +
              ". Cancellation is unavailable.",
      };
    this.memory.pending = { kind: "cancel", order_id: id };
    return {
      state: "confirm_cancel",
      order: current,
      message:
        "Cancel your ₹" +
        current.total +
        " order for " +
        current.items.map((i) => i.quantity + " × " + i.name).join(", ") +
        "? Order ID " +
        id +
        ". Reply yes to cancel or no to keep it.",
    };
  }
  private async orderStatus(id: string, cancel: boolean): Promise<Reply> {
    const data = await this.tools.call(
      cancel ? "cancel_order" : "track_order",
      { order_id: id },
    );
    return {
      state: cancel ? "cancelled" : "tracking",
      order: data,
      order_id: id,
      message:
        "Order " +
        id +
        " is " +
        data.status.toLowerCase().replaceAll("_", " ") +
        ".",
    };
  }
}
function extraWarning(c: Cart) {
  const reasons = [
    c.over_budget ? "your ₹" + c.budget + " budget" : "",
    c.total > 2000 ? "₹2,000" : "",
  ].filter(Boolean);
  return reasons.length ? " This exceeds " + reasons.join(" and ") + "." : "";
}
