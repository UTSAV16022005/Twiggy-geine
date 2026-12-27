// Classify read-only turns before a pending edit or a planner can act on a
// dish name. Keep the remaining words for the normal catalogue and filters.
type Browsing =
  { kind: "pause" | "instructions" } | { kind: "lookup"; text: string };

export function browsing(text: string): Browsing | undefined {
  if (
    /\b(?:not ready to (?:order|buy|add|checkout|check out)|(?:i|we) (?:may|might) (?:get|have|want|add|order|try)|maybe .+ (?:later|tomorrow)|leave .+ (?:off|out of) (?:my |the |our )?(?:order|cart|basket))\b/.test(
      text,
    )
  )
    return { kind: "pause" };
  if (
    /^(?:please |tell me )?how (?:do|can|would|should) (?:i|we) (?:order|add|place|buy|remove|change|cancel)\b/.test(
      text,
    )
  )
    return { kind: "instructions" };

  // A Hinglish craving without an ordering verb requests options.
  if (
    /\b(?:kuch|kush|kuchh)\b/.test(text) &&
    /\b(?:khana|khaana|chahiye)\b/.test(text) &&
    !/\b(?:order|add|mangao|lao)\b/.test(text)
  )
    return {
      kind: "lookup",
      text: text.replace(/\b(?:kush|kuchh)\b/g, "kuch"),
    };
  const discovery =
    /\b(?:looking|browse|show|options|recommend|suggest|find)\b/.test(text);
  const defer =
    /\b(?:no (?:order|ordering|checkout|purchase)|(?:do not|don't) (?:add|order)(?: anything| it)?)(?: (?:yet|for now|please))?\b/;
  if (discovery && defer.test(text))
    return { kind: "lookup", text: text.replace(defer, " ").trim() };
  if (/\bno (?:order|ordering|checkout|purchase) (?:yet|for now)\b/.test(text))
    return { kind: "pause" };

  const price =
    /^(?:(?:what(?:'s| is) (?:the )?(?:cost|price) (?:of|for))|how (?:much|pricey|expensive|costly) (?:is|are|does|do|will|would))\s+/;
  const stock =
    /^(?:(?:do|would) you (?:(?:even|currently|still|also) )?(?:have|serve|sell|offer)|(?:is|are) .+ (?:available|on (?:the |your )?menu|in stock))\b/;
  // Keep the requested count when a hypothetical price question starts
  // with a quantity, so the quote and any later acceptance agree.
  const hypothetical =
    /^(?:what )?if (?:i|we) (?:got|get|had|ordered|order|bought|buy|added|add) /;
  if (hypothetical.test(text)) {
    if (!/\b(?:how much|price|cost|total)\b/.test(text))
      return { kind: "pause" };
    return { kind: "lookup", text: text.replace(hypothetical, "suggest ") };
  }
  if (price.test(text) || stock.test(text))
    return { kind: "lookup", text: text.replace(price, "suggest ") };
}
