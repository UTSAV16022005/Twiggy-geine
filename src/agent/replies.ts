import { translation, type Language } from "../languages.ts";
import type { Reply } from "./conversation.ts";

export type ReceiptDetails = {
  noMatch?: boolean;
  addedAlternative?: boolean;
  saved?: boolean;
  address?: string;
  total?: number;
  suggestion?: {
    quantity: number;
    restaurant: string;
    cartTotal: number;
    budget: number;
    explanation: string;
  };
};

export function renderReply(
  reply: Reply,
  language: Language,
  details: ReceiptDetails,
  unknownAllergy: boolean,
) {
  const t = translation(language);
  if (!t) return reply.message;
  const { cart, order, offer } = reply;
  const status = order
    ? { ...t, PLACED: t.placed, CANCELLED: t.cancelled }[order.status]
    : "";
  function warning(total: number, budget: number) {
    const reasons = [
      total > budget ? "₹" + budget : "",
      total > 2000 ? "₹2,000" : "",
    ].filter(Boolean);
    return reasons.length
      ? " ⚠ " + t!.excess + " (" + reasons.join(", ") + ")."
      : "";
  }
  function receipt() {
    if (!cart?.items.length) return t!.empty;
    return (
      cart.items
        .map((i) => i.quantity + " × " + i.name + " (₹" + i.subtotal + ")")
        .join(", ") +
      ". " +
      t!.total +
      " ₹" +
      cart.total +
      " · " +
      cart.eta_minutes +
      " " +
      t!.minutes +
      "." +
      warning(cart.total, cart.budget)
    );
  }
  switch (reply.state) {
    case "cart":
      return receipt();
    case "preview":
      return (
        receipt() +
        " " +
        t.address +
        " · " +
        details.address +
        ". " +
        (details.addedAlternative ? t.addedAlternative + " " : "") +
        t.askPlace
      );
    case "confirm_again":
      return receipt() + " " + t.repeat;
    case "placed":
      return (
        t.placed + " · ₹" + details.total + ". Order ID " + reply.order_id + "."
      );
    case "suggestion": {
      const s = details.suggestion;
      if (!s || !offer) return reply.message;
      const price = s.quantity * offer.price;
      const alternative = reply.offerInfo?.alternative;
      const note = alternative
        ? t.alternative
            .replace("{requested}", () => alternative.requested)
            .replace("{ingredient}", () => alternative.ingredient) + " "
        : "";
      return (
        s.explanation +
        note +
        s.quantity +
        " × " +
        offer.name +
        " · " +
        s.restaurant +
        " · ₹" +
        price +
        " · " +
        offer.eta_minutes +
        " " +
        t.minutes +
        "." +
        warning(s.cartTotal + price, s.budget) +
        " " +
        (alternative ? t.askAlternative : t.askAdd)
      );
    }
    case "confirm_cancel":
      return order
        ? t.askCancel +
            " ₹" +
            order.total +
            " · " +
            order.items.map((i) => i.quantity + " × " + i.name).join(", ") +
            " · " +
            order.order_id
        : reply.message;
    case "cancelled":
      return t.cancelled + " · " + reply.order_id;
    case "tracking":
      return order
        ? t.tracking +
            " · " +
            status +
            " · " +
            order.order_id +
            (!reply.order_id ? " " + reply.message : "")
        : reply.message;
    case "declined":
      return t.declined;
    // Preserve specific error details and safety instructions where only an
    // English explanation is available.
    case "blocked":
      return (
        (unknownAllergy ? t.allergy : details.noMatch ? t.noMatch : t.blocked) +
        " " +
        reply.message
      );
    case "clarify":
      return details.saved
        ? t.saved + " " + t.clarify
        : t.clarify + " " + reply.message;
  }
}
