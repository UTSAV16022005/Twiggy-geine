// Keep order references intact. The food parser removes hyphens from text.
const orderId = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/i;
export function extractOrderId(message: string) {
  return message.match(orderId)?.[0].toLowerCase();
}

export type Cancellation =
  | { kind: "request"; target: "recent" | "focus" | "order" | "mind" }
  | { kind: "specific"; id: string }
  | { kind: "confirm" | "decline" | "unclear" };

// A whole reply must express consent to cancellation. In particular the
// checkout phrases "place it" and "yes, place the order" are never consent.
export function confirmsCancellation(text: string) {
  return /^(?:(?:yes|ok(?:ay)?|sure|haan(?: ji)?|han)(?:,? (?:please|go ahead|confirm|(?:please )?cancel (?:it|that|(?:my |the |this |that )?order)))?|confirm(?: cancellation)?|go ahead)[.!]*$/.test(
    text,
  );
}

export function cancellationIntent(message: string): Cancellation | undefined {
  const text = message
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!]+$/, "");
  // Leave a bare "cancel" to the existing decline handler.
  if (text === "cancel") return;
  if (
    /^(?:no,? )?(?:please )?(?:don'?t cancel|do not cancel|keep (?:it|(?:my |the |this )?order)(?: please)?$|stop the cancellation)\b/.test(
      text,
    )
  )
    return { kind: "decline" };
  if (confirmsCancellation(text) && /\bcancel(?:lation)?\b/.test(text))
    return { kind: "confirm" };

  const politeQuestion = /^(?:can|could|would) you (?:please )?cancel\b/.test(
    text,
  );
  const phrase = (politeQuestion ? text.replace(/\?$/, "") : text)
    .replace(
      /^(?:actually[, ]+)?(?:(?:can|could|would) you |i(?:'d| would) like to |i (?:need|want) to )?(?:please[, ]+)?/,
      "",
    )
    .replace(/[, ]+please$/, "");
  if (/^(?:i(?:'ve| have)? )?changed my mind$/.test(phrase))
    return { kind: "request", target: "mind" };

  const id = extractOrderId(phrase);
  if (
    id &&
    /^cancel (?:(?:my |the )?order(?: id)?[ :]+)?#?@id$/.test(
      phrase.replace(id, "@id"),
    )
  )
    return { kind: "specific", id };

  // Accept only a single complete target. Do not infer the latest order
  // from a malformed ID, a list of orders or a qualified instruction.
  const target =
    phrase.match(/^cancel (.+)$/)?.[1] ??
    phrase.match(
      /^i (?:(?:do not|don'?t) want|no longer want) (.+?)(?: anymore| any more)?$/,
    )?.[1];
  if (
    target &&
    /^(?:(?:my|the) )?(?:last|latest|most recent|previous) order$/.test(target)
  )
    return { kind: "request", target: "recent" };
  if (
    target &&
    /^(?:it|this|that|this one|that one|this order|that order)$/.test(target)
  )
    return { kind: "request", target: "focus" };
  if (target && /^(?:my |the )?order$/.test(target))
    return { kind: "request", target: "order" };
  if (/\b(?:cancel|cancellation|changed my mind)\b/.test(text))
    return { kind: "unclear" };
}
