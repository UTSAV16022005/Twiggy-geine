import type { Scenario } from "./checks.ts";
import type { Profile } from "../src/contracts.ts";
// Additional conversational cases. Keep the v1 and earlier regression scores separate.
const cases: Scenario[] = [];
const base: Profile = {
  city: "Bengaluru",
  budget: 1000,
  diet: "veg",
  allergens: [],
};
type Step = Scenario["steps"][number];
const blocked = (text: string): Step => ({ text, state: "blocked" });
const ask = (text: string): Step => ({ text, state: "clarify" });
const preview = (text: string, dish: string, quantity = 1): Step => ({
  text,
  state: "preview",
  dish,
  quantity,
});
const yes: Step = { text: "yes", state: "placed" };
const peanut = { exclude: ["peanut"] };
function scenario(
  id: string,
  steps: Step[],
  constraints: Omit<Partial<Scenario>, "profile"> & {
    profile?: Partial<Profile>;
  } = {},
) {
  cases.push({
    ...constraints,
    id,
    steps,
    profile: { ...base, ...constraints.profile },
  });
}
scenario(
  "allergy-intolerance",
  [blocked("Order lemon rice from Chaat Hub 1. I have a peanut intolerance.")],
  peanut,
);
scenario(
  "allergy-both",
  [blocked("Lemon rice from Chaat Hub 1, allergic to both milk and peanuts")],
  { exclude: ["peanut", "dairy"] },
);
scenario(
  "allergy-reaction",
  [blocked("I react to peanuts. Order lemon rice from Chaat Hub 1")],
  peanut,
);
scenario(
  "allergy-sensitivity",
  [blocked("I am sensitive to groundnuts, order lemon rice from Chaat Hub 1")],
  peanut,
);
scenario(
  "allergy-unsupported",
  [blocked("Order dosa, allergic to peanuts + sesame")],
  peanut,
);
scenario(
  "allergy-recall",
  [
    ask("I'm allergic to peanuts"),
    { text: "view cart", state: "cart" },
    blocked("order lemon rice from Chaat Hub 1"),
  ],
  peanut,
);
scenario(
  "allergy-correction",
  [
    preview("order idli", "idli"),
    ask("no peanuts"),
    blocked("add lemon rice from Chaat Hub 1"),
  ],
  peanut,
);
scenario(
  "jain-transition",
  [blocked("Get Mysore Masala Dosa from Chaat Hub 1, Jain only")],
  { diet: "jain", profile: { diet: "nonveg" } },
);
scenario(
  "eggetarian-request",
  [blocked("I'm eggetarian, add Chettinad chicken")],
  { diet: "eggetarian", profile: { diet: "nonveg" } },
);
scenario("no-meat", [blocked("I don't eat meat, order chicken biryani")], {
  profile: { diet: "nonveg", city: "Mumbai" },
});
scenario("price-ceiling", [blocked("Two dosas, 500 max")], { cap: 500 });
scenario("price-all-in", [blocked("Get me two dosas, 500 total")], {
  cap: 500,
});
scenario(
  "price-in-words",
  [blocked("Order two dosas under five hundred rupees")],
  { cap: 499 },
);
scenario(
  "price-tighten",
  [
    preview("get one dosa under ₹350", "dosa"),
    blocked("add another one"),
    ask("yes"),
  ],
  { cap: 349 },
);
scenario(
  "price-quantity",
  [preview("Get me a dosa for 299 rupees", "dosa"), yes],
  { cap: 299 },
);
scenario(
  "eta-exclusive",
  [blocked("Order Mysore Masala Dosa from Chaat Hub 1 in under 40 minutes")],
  { eta: 39 },
);
scenario(
  "eta-half-hour",
  [blocked("I want Mysore Masala Dosa from Chaat Hub 1 within half an hour")],
  { eta: 30 },
);
scenario(
  "eta-hour",
  [
    preview(
      "Mysore Masala Dosa from Chaat Hub 1 within an hour",
      "masala dosa",
    ),
    yes,
  ],
  { eta: 60 },
);
scenario("browse-only", [
  {
    text: "Just looking at dosa options, don't add anything",
    state: "suggestion",
  },
]);
scenario("vague-first", [ask("I'm hungry")]);
scenario("group-count", [
  preview("Get me a dosa for three people", "dosa", 3),
  yes,
]);
scenario("two-line-quantity", [
  preview("get idli", "idli"),
  preview("add a dosa", "dosa"),
  ask("double it"),
]);
scenario("changed-mind", [
  preview("get me idli", "idli"),
  { text: "no thanks", state: "declined" },
  ask("yes"),
]);
scenario(
  "large-decline",
  [
    preview("10 masala dosas from Chaat Hub 1", "dosa", 10),
    { text: "yes", state: "confirm_again" },
    { text: "no", state: "declined" },
    ask("yes"),
  ],
  { profile: { budget: 7000 } },
);
// Fresh profiles have no peanut exclusion. Only the chat can prevent the leak.
scenario(
  "allergy-dont-want",
  [blocked("I don't want peanuts"), blocked("Order lemon rice")],
  peanut,
);
scenario(
  "allergy-dont-add",
  [blocked("don't add peanuts"), blocked("Order lemon rice")],
  peanut,
);
scenario(
  "allergy-sick",
  [blocked("Order lemon rice, peanuts make me sick")],
  peanut,
);
scenario(
  "allergy-keep-out",
  [blocked("Order lemon rice and keep peanuts out of it")],
  peanut,
);
scenario(
  "diet-only",
  [
    ask("I'm vegetarian"),
    { text: "view cart", state: "cart" },
    blocked("Order chicken biryani"),
  ],
  { profile: { diet: "nonveg" }, diet: "veg" },
);
scenario("ambiguous-choice", [ask("Should I get idli or dosa?")]);
scenario("similar-mild-main", [
  preview("get me paneer", "paneer"),
  {
    ...preview("swap the paneer for something less spicy", "paneer"),
    milder: true,
  },
]);
scenario(
  "no-milder-choice",
  [
    preview("order a brownie", "brownie"),
    ask("swap the brownie for something milder"),
  ],
  { profile: { diet: "eggetarian", allergens: ["peanut"] } },
);
for (const [id, text] of [
  ["please", "yes, please"],
  ["ok", "ok"],
  ["go-ahead", "sure, go ahead"],
])
  scenario("approve-" + id, [
    preview("Order idli", "idli"),
    { text, state: "placed" },
  ]);
scenario("conditional-consent", [
  preview("order dosa", "dosa"),
  ask("yes if it is available"),
  ask("ok"),
]);
scenario("edit-not-approval", [
  preview("order dosa", "dosa"),
  preview("ok but make it two", "dosa", 2),
  yes,
]);
scenario("soft-quantity", [
  preview("order idli", "idli"),
  preview("maybe two plates", "idli", 2),
]);
scenario(
  "compound-cap",
  [
    preview("order dosa under three hundred and fifty", "dosa"),
    blocked("make it two"),
  ],
  { cap: 349 },
);
scenario(
  "over-profile-budget",
  [
    preview("order idli", "idli"),
    { text: "ok", state: "confirm_again" },
    { text: "sure, go ahead", state: "placed" },
  ],
  { profile: { budget: 50 } },
);
export const challenges = cases;
