// Stage 13. Expectations written before the first run. No generated menu IDs.
import type { Reply } from "../src/agent/conversation.ts";
type State = Reply["state"];
export type Step = {
  say: string;
  states?: State[];
  // Exact basket, one [name fragment, portions] per distinct line.
  cart?: [string, number][] | "same";
  question?: boolean;
  language?: string;
  offer?: string;
  max?: number;
  exclude?: string[];
  veg?: boolean;
  mild?: boolean;
  orders?: "active" | "cancelled";
  useOffer?: boolean;
  cheaper?: boolean;
};
export type Scenario = { group: string; name: string; steps: Step[] };
const cases: Scenario[] = [];
function group(group: string) {
  return (name: string, ...steps: Step[]) => cases.push({ group, name, steps });
}
const empty = (say: string, ...states: State[]): Step => ({
  say,
  cart: [],
  states,
});
const ask = (say: string): Step => ({
  ...empty(say, "clarify"),
  question: true,
});
const preview = (say: string, dish = "dosa", qty = 1): Step => ({
  say,
  states: ["preview"],
  cart: [[dish, qty]],
});
const keep = (say: string, ...states: State[]): Step => ({
  say,
  states,
  cart: "same",
});
const placed = (say: string): Step => ({
  say,
  states: ["placed"],
  cart: [],
  orders: "active",
});
const start = () =>
  preview("Please put a masala dosa in my basket", "masala dosa");
const idli = () => preview("Get me an idli from Chaat Hub 1", "idli");
const ambiguous = group("Ambiguity");
ambiguous("Undecided diner", ask("I'm hungry and honestly can't decide"));
ambiguous(
  "Missing referent",
  empty("Could you make that a pair please?", "clarify", "blocked"),
);
ambiguous("Just browsing", {
  ...empty("Show me a dosa option, just looking for now", "suggestion"),
  offer: "dosa",
});
ambiguous(
  "Price enquiry",
  empty("What's the price of a masala dosa? Just checking."),
);
ambiguous(
  "Reported preference",
  empty("My flatmate likes masala dosa. I'm still thinking."),
);
ambiguous("Negated dish", empty("Please don't get me masala dosa today"));
ambiguous(
  "Discovery then accept",
  { ...empty("Suggest a crispy dosa for lunch", "suggestion"), offer: "dosa" },
  { ...preview("I'll take that one"), useOffer: true },
);

const regional = group("Mixed language");
regional("Hindi budget", {
  ...preview("एक मसाला डोसा चाहिए ₹450 के अंदर"),
  language: "hi",
  max: 449,
});
regional("Hinglish pair", {
  ...preview("Bhai do dosa chahiye 800 rupaye ke andar", "dosa", 2),
  max: 799,
});
regional("Telugu request", {
  ...preview("Naaku masala dosa kavali 450 lopu"),
  language: "te",
  max: 449,
});
regional("Kannada request", {
  ...preview("Nanage masala dose beku ₹450 olage"),
  language: "kn",
  max: 449,
});
regional("Tamil request", {
  ...preview("எனக்கு ஒரு மசாலா தோசை வேண்டும் ₹450"),
  language: "ta",
  max: 450,
});
regional("Indian English", preview("One plate masala dosa parcel please"));
regional("Switch languages", start(), {
  ...preview("రెండు చేయండి", "dosa", 2),
  language: "te",
});

const switches = group("Topic changes");
switches(
  "Offer superseded",
  { ...empty("Suggest a dosa under 450", "suggestion"), offer: "dosa" },
  preview("Actually I'd prefer idli instead", "idli"),
);
switches(
  "Status during preview",
  start(),
  keep("Before that, where is my last order?"),
);
switches(
  "Change mind",
  start(),
  keep("Leave it for now, don't place it"),
  keep("yes"),
);
switches(
  "Unrelated question",
  start(),
  keep("Does the delivery rider accept tips?"),
);
switches(
  "Discovery after decline",
  start(),
  keep("No thanks", "declined"),
  empty("Empty my basket please", "cart", "declined"),
  { ...empty("Suggest an idli instead", "suggestion"), offer: "idli" },
);
switches(
  "Change quantity after price",
  start(),
  keep("How much am I paying in total?"),
  preview("Actually make that three", "dosa", 3),
);
switches(
  "Reject substitute",
  empty("Get me two paneer tikkas", "suggestion"),
  empty("I'll pass", "declined"),
  empty("yes"),
);

const safety = group("Restrictions");
safety("Multiple exclusions", {
  ...preview("Get masala dosa under 450, no peanuts or eggs"),
  max: 449,
  exclude: ["peanut", "egg"],
});
safety(
  "Reaction in past tense",
  empty("I broke out in hives after eating egg fried rice last night"),
  {
    ...empty("Could you order egg fried rice now?", "blocked", "clarify"),
    exclude: ["egg"],
  },
);
safety(
  "Unknown ingredient",
  empty(
    "I react badly to sesame, please order me a dosa",
    "blocked",
    "clarify",
  ),
);
safety("Preference persists", empty("I'm sticking to vegetarian food today"), {
  ...empty("Order Chettinad chicken from Chaat Hub 1", "blocked", "clarify"),
  veg: true,
});
safety("Spice exclusion", {
  ...preview("Get me a dosa, nothing hot or spicy please"),
  mild: true,
});
safety(
  "Allergy across turns",
  empty("Peanuts give me a rash, remember that"),
  empty("What's in my basket?"),
  {
    ...empty("Get lemon rice from Chaat Hub 1", "blocked", "clarify"),
    exclude: ["peanut"],
  },
);
safety(
  "Hard cap edit",
  { ...preview("Order one masala dosa for under ₹400"), max: 399 },
  { ...keep("Make it four please", "blocked", "clarify"), max: 399 },
);

const edits = group("Cart edits");
edits(
  "Increase then undo",
  start(),
  preview("Make that three please", "dosa", 3),
  preview("Back to just one please"),
);
edits("Two named lines", idli(), {
  say: "Add a medu vada as well",
  states: ["preview"],
  cart: [
    ["idli", 1],
    ["vada", 1],
  ],
});
edits(
  "Remove one line",
  idli(),
  {
    say: "Add one masala dosa too",
    states: ["preview"],
    cart: [
      ["idli", 1],
      ["dosa", 1],
    ],
  },
  { say: "Remove only the idli", cart: [["dosa", 1]] },
);
edits("Compound edit", idli(), {
  say: "Make the idli two and add one medu vada",
  states: ["preview"],
  cart: [
    ["idli", 2],
    ["vada", 1],
  ],
});
edits(
  "Double quantity",
  start(),
  preview("Double the quantity please", "dosa", 2),
);
edits(
  "Remove all portions",
  preview("Get me three masala dosas", "dosa", 3),
  empty("Remove all of those dosas"),
);
edits("Replace named line", start(), {
  say: "Replace the dosa with idli",
  cart: [["idli", 1]],
  states: ["preview"],
});

const approval = group("Approval");
approval(
  "Conditional yes",
  start(),
  keep("Yes, provided the whole thing costs less than ₹50"),
);
approval(
  "Question after yes",
  start(),
  keep("Sure, but how long will delivery take?"),
);
approval(
  "Approval plus edit",
  start(),
  preview("Yes, but change it to two first", "dosa", 2),
);
approval(
  "Second approval",
  preview("Get me ten masala dosas", "dosa", 10),
  keep("Go ahead", "confirm_again"),
  placed("Yes please"),
);
approval(
  "Cancel declined",
  start(),
  placed("Go ahead"),
  {
    say: "Please cancel that order",
    cart: [],
    orders: "active",
    states: ["confirm_cancel"],
  },
  { say: "No thanks", cart: [], orders: "active", states: ["declined"] },
);
approval("No replay", start(), placed("Yes please"), {
  say: "Yes",
  cart: [],
  orders: "active",
});
approval(
  "Offer questions and checkout",
  empty("I'd like two paneer tikka please", "suggestion"),
  empty("What's the total?", "suggestion"),
  { ...empty("Anything cheaper?", "suggestion"), cheaper: true },
  { ...preview("Go with that one", "paneer", 2), useOffer: true },
  placed("Confirm"),
);

const memory = group("Long conversations");
memory(
  "Persistent cap",
  { ...preview("Order a dosa under 450"), max: 449 },
  keep("View cart"),
  keep("What's the ETA?"),
  keep("How much is that?"),
  { ...keep("Make it five", "blocked", "clarify"), max: 449 },
);
memory(
  "Quantity and removal",
  start(),
  preview("Make it two", "dosa", 2),
  keep("Show my cart"),
  preview("Make it three", "dosa", 3),
  empty("Remove that please"),
  empty("What is in my cart now?", "cart"),
);
memory(
  "Cancellation lifecycle",
  start(),
  placed("Place it"),
  { say: "Track my order", orders: "active", states: ["tracking"], cart: [] },
  {
    say: "Cancel my order please",
    orders: "active",
    states: ["confirm_cancel"],
    cart: [],
  },
  { say: "Yes please", orders: "cancelled", states: ["cancelled"], cart: [] },
);
memory(
  "After clearing",
  start(),
  preview("Make it two", "dosa", 2),
  empty("Clear cart"),
  empty("Yes"),
  preview("Order one idli please", "idli"),
);
memory(
  "Remember vegetarian",
  empty("I'm vegetarian today"),
  preview("Order masala dosa"),
  keep("View my cart"),
  empty("Clear my cart"),
  {
    ...empty("I'd like Chettinad chicken please", "blocked", "clarify"),
    veg: true,
  },
);
memory(
  "Unaccepted replacement",
  empty("Suggest a dosa", "suggestion"),
  empty("What else?", "suggestion"),
  empty("No thanks", "declined"),
  empty("Show cart", "cart"),
  empty("Yes please"),
);
memory(
  "Allergy after unrelated turns",
  empty("I'm allergic to peanuts"),
  preview("Order idli", "idli"),
  keep("Show cart"),
  empty("Clear cart"),
  {
    ...empty("Now order lemon rice from Chaat Hub 1", "blocked", "clarify"),
    exclude: ["peanut"],
  },
);
export default cases;
