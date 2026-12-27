import type { Cart } from "../contracts.ts";
import { amount, count } from "./intent.ts";

// Resolve only complete commands. Ordinal words in a question, a conditional
// approval or quoted text must not become an instruction to change the cart.
const ordinals = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
];
const ordinal = String.raw`(?:${ordinals.join("|")}|last|previous|#?\d+(?:st|nd|rd|th)?)`;
const numbered = String.raw`(?:number )?(?:${ordinal}|${amount})`;
const offerVerb =
  "give me|add|take|order|choose|go with|i'll take|i'll have|i would like|i'd like|i want";
const askVerb = "show me|what was|what is|how much was|how much is|go back to";
const option = new RegExp(
  String.raw`^(?:(?:(?<buy>${offerVerb})|${askVerb}) )?(?:(?:the|that|this) )?(?:` +
    String.raw`(?<before>${ordinal}) (?:option|suggestion|one|choice)|` +
    String.raw`(?:option|suggestion|choice) (?<after>${numbered})|` +
    String.raw`(?:one|option|choice) you (?:suggested|showed)(?: me)? (?<recalled>${ordinal})|` +
    String.raw`(?<pair>former|latter)(?: one| option| choice)?(?: of (?:the|those|these) two)?` +
    String.raw`)(?: (?:you (?:showed|suggested)(?: me)?(?: earlier)?|from earlier|again))?$`,
);
const line = new RegExp(
  String.raw`^(remove|delete|drop|double|triple|keep everything (?:except|but)|make|set|change) (?:the |my )?(?:` +
    String.raw`(${ordinal}) (?:cart )?(?:item|dish|line)|(?:cart )?(?:item|dish|line) (${numbered})` +
    String.raw`)(?: (?:to )?(${amount}))?$`,
);
const keep = new RegExp(
  String.raw`^keep (?:(?:just|only) )?(?:the )?(first|last) (${amount}) (?:cart )?(?:items|dishes|lines)$`,
);
const between =
  /^(?:remove|drop|delete) (?:the )?(?:item|dish|line|one) between (?:the )?(.+?) and (?:the )?(.+)$/;
const end =
  /^(?:remove|drop|delete) (?:the )?(?:item|dish|line|one) at the (?:very )?(start|beginning|end)(?: of (?:my |the )?(?:cart|basket))?$/;
// An incomplete reference should never fall through to a dish search.
const partial = new RegExp(
  String.raw`\b(?:former|latter|(?:item|dish|line|one) (?:between|at the (?:very )?(?:start|beginning|end))|(?:option|suggestion|choice|item|line|dish) ${numbered}|(?:first|last) ${amount} (?:cart )?(?:items|lines|dishes)|one you (?:suggested|showed)(?: me)? ${ordinal})\b`,
);
const replay =
  /^(?:(?:get me|order|give me|i want) )?(?:(?:the )?same as (?:yesterday|(?:my )?last (?:order|time))|(?:reorder|repeat|order) (?:my |the )?(?:last|previous|yesterday's) order|(?:reorder|repeat|order|get me|give me|i want|i'd like|i would like|i'll have) what i (?:had|ordered) (?:yesterday|last time))(?:,? (?:but )?(less spicy|milder))?$/;
function position(token: string) {
  token = token.replace(/^number /, "");
  if (token === "last" || token === "previous") return token;
  const i = ordinals.indexOf(token);
  return i >= 0 ? i + 1 : count(token.replace(/^#|(?:st|nd|rd|th)$/g, ""));
}
export type Reference =
  | {
      kind: "option";
      index: number | "last" | "previous" | "former" | "latter";
      accept: boolean;
    }
  | { kind: "line"; index: number | "last"; quantity?: number; factor?: number }
  | { kind: "keep"; last: boolean; count: number }
  | { kind: "between"; left: string; right: string }
  | { kind: "undo"; previousOffer: boolean }
  | { kind: "replay"; yesterday: boolean; milder: boolean }
  | { kind: "unclear" };
export function reference(text: string): Reference | undefined {
  const phrase = text
    .replace(/^please /, "")
    .replace(/[.!?]+$/, "")
    .replace(/,? (?:please|thanks|thank you)$/, "");
  const query = text.includes("?");
  const offer = phrase.match(option)?.groups;
  if (offer)
    return {
      kind: "option",
      index:
        offer.pair === "former" || offer.pair === "latter"
          ? offer.pair
          : position(offer.before ?? offer.after ?? offer.recalled),
      accept: !query && !!offer.buy,
    };
  const range = phrase.match(keep);
  if (range && !query)
    return { kind: "keep", last: range[1] === "last", count: count(range[2]) };
  const edge = phrase.match(end);
  if (edge && !query)
    return { kind: "line", index: edge[1] === "end" ? "last" : 1, factor: 0 };
  const middle = phrase.match(between);
  if (middle && !query)
    return { kind: "between", left: middle[1], right: middle[2] };
  const change = phrase.match(line);
  if (change) {
    const [, action, before, after, n] = change;
    const index = position(before ?? after);
    if (index === "previous" || query) return { kind: "unclear" };
    if (["make", "set", "change"].includes(action)) {
      const qty = count(n);
      return qty >= 1 && qty <= 100
        ? { kind: "line", index, quantity: qty }
        : { kind: "unclear" };
    }
    if (n) return { kind: "unclear" };
    return {
      kind: "line",
      index,
      factor: action === "double" ? 2 : action === "triple" ? 3 : 0,
    };
  }
  const past = phrase.match(replay);
  if (past && !query)
    return {
      kind: "replay",
      yesterday: phrase.includes("yesterday"),
      milder: !!past[1],
    };
  if (
    !query &&
    /^(?:undo(?: (?:the |my )?(?:last )?(?:edit|change))?|(?:restore|go back to|bring back|return to) (?:my |the )?(?:previous|prior|last) (?:selection|cart|basket))$/.test(
      phrase,
    )
  )
    return { kind: "undo", previousOffer: !phrase.startsWith("undo") };
  if (partial.test(phrase)) return { kind: "unclear" };
  // A reference with an extra condition needs clarification, never a guessed dish.
  if (
    /\b(?:yesterday|(?:what i|what did i) (?:have|had|order|ordered) last time|undo|previous selection|same as last time|(?:reorder|repeat) (?:my |the )?(?:last|previous) order|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|last|previous|\d+(?:st|nd|rd|th)) (?:cart )?(?:option|suggestion|item|dish|line|one|choice)|(?:option|suggestion) #?\d+)\b/.test(
      phrase,
    )
  )
    return { kind: "unclear" };
}

export type Snapshot = {
  version: number;
  items: { dish_id: string; quantity: number }[];
  max_total?: number;
  diet: Cart["diet"];
  exclude_allergens: Cart["exclude_allergens"];
};
export function snapshot(cart: Cart): Snapshot {
  return {
    version: cart.version,
    items: cart.items.map((i) => ({ dish_id: i.id, quantity: i.quantity })),
    max_total: cart.max_total ?? undefined,
    diet: cart.diet,
    exclude_allergens: cart.exclude_allergens,
  };
}
