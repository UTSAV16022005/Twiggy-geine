// A substitute keeps its original request even when the diner asks for
// another option. The dish ID always comes from the stored offer.
export type Alternative = { requested: string; ingredient: string };

// Only standalone questions about menu labels belong here. A declaration,
// exclusion or reaction in the same message still goes to constraint parsing.
export function asksAboutLabels(text: string) {
  return /^(?:is (?:it|this|that) (?:veg|vegetarian|nonveg|non veg|jain)|does (?:it|this|that) (?:have|contain) (?:any )?(?:peanuts?|nuts?|tree nuts?|milk|dairy|eggs?|soy|gluten|wheat|shellfish))\??$/.test(
    text,
  );
}

// A whole reply can accept one offer. A conditional reply or a question
// must never be parsed as an instruction to add a new, unnamed dish.
export function offerReply(text: string) {
  const phrase = text.replace(/[.!]+$/, "").trim();
  const action = phrase
    .replace(/^(?:yes|ok(?:ay)?|sure|go ahead)[, ]+/, "")
    .replace(/^please[, ]+|[, ]+please$/g, "");
  if (
    /^(?:yes|okay|ok|sure)[, ]+(?:that|this) one$/.test(phrase) ||
    /^(?:add|take|order|choose|accept|go with|i(?:'ll| will) (?:take|have)|let's (?:take|go with)) (?:it|(?:that|this)(?: one| dish| option| alternative| substitute)?|the (?:alternative|substitute|suggestion|suggested dish))(?: (?:to (?:my |the )?cart|instead))?$/.test(
      action,
    )
  )
    return "accept";
  if (
    /^(?:no[, ]+)?(?:skip (?:it|that|this one)|don't add (?:that|it)|no (?:substitutes|alternatives)|i'll pass|pass)$/.test(
      action,
    )
  )
    return "decline";

  if (asksAboutLabels(phrase)) return "labels";
  const question = action.replace(/^(?:but |and )?/, "").replace(/\?$/, "");
  if (
    /^(?:why(?: (?:that|this)(?: one| dish| alternative)?)?|what(?:'s| is) (?:the )?difference|what are you suggesting|what's the alternative)$/.test(
      question,
    )
  )
    return "reason";
  if (
    /^(?:how (?:much(?: (?:is (?:it|that)|(?:does|will|would) (?:it|that|this) cost))?|long(?: (?:will|does|would) (?:it|that) take)?|soon)|what(?:'s| is) (?:the |its )?(?:price|cost|eta|total|delivery time)|price|eta)$/.test(
      question,
    )
  )
    return "cost";
  if (
    /^(?:what (?:are the allergens|allergens (?:are listed|does it (?:have|contain)))|any allergens|is it (?:spicy|mild)|how (?:spicy|hot) is it|what(?:'s| is) (?:the )?spice level)$/.test(
      question,
    )
  )
    return "labels";
  if (
    /^(?:add|take|order|accept|go with|i'll take|i'll have) (?:it|that|this|the alternative|the substitute)\b/.test(
      action,
    )
  )
    return "unclear";
}

// The seed has no course field. Use broad serving roles and prefer
// the same preparation when looking for a milder alternative.
export function course(name: string) {
  if (
    /\b(?:cake|brownie|custard|jamun|rasmalai|chikki|dessert|kulfi|halwa|ice cream|kheer|jalebi)\b/i.test(
      name,
    )
  )
    return "dessert";
  if (/\b(?:tea|coffee|chai|lassi|juice|soda|shake)\b/i.test(name))
    return "drink";
  if (/\b(?:chaat|vada pav|puri|dabeli|samosa|bhel)\b/i.test(name))
    return "snack";
  if (/\b(?:salad|bowl)\b/i.test(name)) return "light";
  return "main";
}
