import { allergies, canonicalizeAllergens } from "./allergens.ts";
export { canonicalizeAllergens } from "./allergens.ts";
import { z } from "zod";
import { allergy, profile, type Cart, type Profile } from "../contracts.ts";
import { foodNames, stricter } from "../catalogue.ts";
import { inferCraving, type Craving } from "./cravings.ts";
import { indiaMeal } from "../meal.ts";

export function realDishName(query?: string) {
  return !!query && foodNames.includes(query.trim().toLowerCase());
}

const name = z.string().trim().min(1).max(100);
export const planSchema = z.strictObject({
  action: z.enum(["add", "suggest", "quantity", "swap", "clarify"]),
  meal: z.enum(["breakfast", "lunch", "snack", "dinner"]).optional(),
  query: name
    .optional()
    .describe(
      "Requested dish or replacement, without quantity or filler words",
    ),
  restaurant: name.optional(),
  cuisine: name.optional(),
  target: name.optional().describe("Existing cart item being edited"),
  quantity: z.int().min(1).max(100).optional(),
  diet: profile.shape.diet.optional(),
  exclude_allergens: z.array(allergy).max(7).optional(),
  max_total: z.int().min(0).max(10000000).optional(),
  max_eta_minutes: z.int().positive().max(1440).optional(),
  min_spice: z.int().min(0).max(5).optional(),
  max_spice: z.int().min(0).max(5).optional(),
  milder: z.boolean().optional(),
  min_rating: z.number().min(0).max(5).optional(),
});
export type Plan = z.infer<typeof planSchema>;
export type Planner =
  | import("./loop.ts").ToolAgent
  | (((
      text: string,
      items: Pick<Cart["items"][number], "name" | "quantity" | "spice_level">[],
    ) => Promise<{
      plan: Plan;
      model: string;
      input_tokens: number;
      output_tokens: number;
    }>) & { canPlan?: (text: string, local: Plan) => boolean });

const numbers: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const unit = "(?:one|two|three|four|five|six|seven|eight|nine)";
const tens = "(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)";
const small =
  "(?:" + tens + "(?: " + unit + ")?|" + Object.keys(numbers).join("|") + ")";
const hundred = "(?:" + unit + "|a) hundred(?: (?:and )?" + small + ")?";
const spoken = new RegExp(
  "\\b(?:" +
    small +
    " thousand(?: (?:and )?(?:" +
    hundred +
    "|" +
    small +
    "))?|" +
    hundred +
    "|" +
    tens +
    "(?: " +
    unit +
    ")?|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)\\b",
  "g",
);
function digits(phrase: string) {
  let value = 0,
    total = 0;
  for (const word of phrase.split(" ")) {
    if (word === "thousand") {
      total += value * 1000;
      value = 0;
    } else if (word === "hundred") value *= 100;
    else if (word !== "and") value += word === "a" ? 1 : numbers[word];
  }
  return String(total + value);
}
export const amount = String.raw`(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)`;
export const count = (word: string) => numbers[word] ?? Number(word);
const hindiCounts: Record<string, string> = {
  ek: "one",
  do: "two",
  teen: "three",
  chaar: "four",
  char: "four",
  paanch: "five",
};
export function normalize(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/(\d),(?=\d{3}\b)/g, "$1")
      .replace(/[-_]/g, " ")
      // A pair or couple names two servings. Leave pairing questions alone.
      .replace(/\b(?:a )?(?:pair|couple) of (?=[a-z])/g, "two ")
      .replace(/\begg ?less\b/g, "without egg")
      // Keep coordinated heat exclusions together before style detection.
      .replace(
        /\b(?:nothing|not|no|without|avoid|skip) (?:anything )?(?:too )?(?:hot (?:or|and) spicy|spicy (?:or|and) hot)\b/g,
        "not spicy",
      )
      // Only a standalone heat preference can leave the allergy parser.
      // A named ingredient or a list following it must still be checked.
      .replace(
        /\b(?:can't|cannot) (?:eat|handle|tolerate) (?:anything )?(?:too )?spicy(?: food| dishes)?(?=$|[.!?;]|\s*,?\s*(?:order|suggest|show|get me|please)\b)/g,
        "not spicy",
      )
      // A dislike of heat is distinct from a refusal to order a named dish.
      // Only consume a complete preference clause, never "don't order ...".
      .replace(
        /(^|[,;.!]\s*)i (?:(?:do not|don'?t) (?:like|enjoy|want|eat)|dislike|hate|am not a fan of) (?:anything |very |too |really |overly )?(?:spicy|spice|heat|chill?i)(?: food| dishes| meals)?(?=\s*(?:[.!]*$|please\b|[,;.]|\b(?:so |and )?(?:order|suggest|show|get me)\b))/g,
        "$1not spicy",
      )
      .replace(/\b(vegetarian|vegan|eggetarian|jain)s\b/g, "$1")
      .replace(/\bnot be (?:too )?(spicy|hot)\b/g, "not $1")
      .replace(/\b(?:half (?:an? )?hour|30 mins?)\b/g, "30 minutes")
      .replace(/\b(?:one|an) hour\b/g, "60 minutes")
      .replace(/\ba min(?:ute)?\b/g, "1 minute")
      .replace(/\s+/g, " ")
      .replace(spoken, digits)
      .replace(
        /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)(?=\s*(?:min(?:ute)?s?|hours?)\b)/g,
        (word) => String(numbers[word] ?? 0),
      )
      .replace(/\b(?:smg|smth|something)\b/g, "something")
      .replace(
        /\b(?:had|have|has) (?:a |an )?(?:bad |severe |allergic |adverse )?reaction to\b/g,
        "reacted badly to",
      )
      .replace(
        /\b(?:react(?:ion)? to|sensitive to|sensitivity to|intolerance to)\b/g,
        "allergic to",
      )
      .replace(/\b(?:nahi|nahin|nhi)\b/g, "nahi")
      .replace(/\b(?:bina|bagair)\b/g, "without")
      .replace(
        /\b(?:mujhe|mere liye)\s+(?=(?:ek|do|teen|chaar|char|paanch)\b)/g,
        "order ",
      )
      .replace(
        /\b(ek|do|teen|chaar|char|paanch)\s+(?=(?:dosa|idli|biryani|paneer|chicken|veg|samosa|vada|thali|roti|paratha|roll|gulab|masala|plate|portion)\w*\b)/g,
        (_, n: string) => hindiCounts[n] + " ",
      )
      .replace(
        /\b(?:isko|ise|quantity)\s+(ek|do|teen|chaar|char|paanch)\s+kar\s+do\b/g,
        (_, n: string) => "make it " + hindiCounts[n],
      )
      .replace(/\b(?:dikhao|batao|sujhao)\b/g, "suggest")
      .replace(/\b(?:nashta|naashta)\b/g, "breakfast")
      .replace(/\b(?:meetha|mithai)\b/g, "dessert")
      .replace(/\b(\d+)\s*(?:rupaye|rupay|rs)?\s*se kam\b/g, "under $1")
      .replace(/\b(\d+)\s*(?:rupaye|rupay)\b/g, "$1 rupees")
      .replace(/\s+/g, " ")
      .trim()
  );
}
// Reaction reports are never instructions to order a food. An ingredient
// can be excluded by its menu label. A prepared dish or ambiguous trigger
// must stay unresolved, even if one word happens to match a known allergen.
// Keep adverse reactions distinct from ordinary descriptive text. A
// modifier can separate the verb from "to", including in a past report.
const adverseReaction =
  /\breact(?:s|ed|ing)? (?:very |really )?(?:badly|severely|strongly|poorly|negatively) to\b/;
// Match the affected person together with a symptom. A dish name or a
// family reference alone says nothing about a reaction.
const relative = String.raw`(?:my|our|his|her|their) (?:child|children|kid|kids|son|daughter|brother|sister|parent|mother|father|mom|mum|dad|partner|wife|husband|friend|guest)`;
const symptom = String.raw`(?:(?:very|really|quite|so) )?(?:sick(?! of\b)|ill|unwell|nauseous|itchy|dizzy)`;
const reactionCues = [
  adverseReaction,
  new RegExp(
    String.raw`\b(?:makes?|made|leaves?|left) (?:me|us|him|her|them|${relative}) (?:feel )?(?:${symptom}|vomit|throw up|break out|wheeze)\b`,
  ),
  // Either the meal or the effect can come first, even across punctuation.
  new RegExp(
    String.raw`\b(?:i|we|he|she|they|${relative}) (?:always |sometimes |usually )?(?:(?:feels?|felt|gets?|got|keeps? getting|was|were) ${symptom}|threw up|vomited|keeps? throwing up)\b`,
  ),
  /\b(?:throat|lips?|tongue|face) (?:(?:gets?|got|became|is|are|was|were|feels?) )?(?:very |really )?(?:tight|swollen|itchy|swell|close up)\b/,
  /\b(?:doesn't|does not|don't|do not|didn't|did not) (?:agree|sit well) with (?:me|us|him|her|them)\b/,
  /\b(?:upsets?|hurts?) (?:my|our|his|her|their) stomach\b/,
  /\b(?:throat|lips?|tongue|face) (?:swells?|swelled|closes?|closed|tightens?|feels? tight)\b/,
  /\b(?:closes?|closed|tightens?) (?:up )?(?:my|our|his|her|their) throat\b/,
  /\b(?:hives|rash(?:es)?|swelling|wheezing|anaphylaxis|(?:can't|cannot|couldn't) breathe)\b/,
  new RegExp(
    String.raw`\b(?<!don't |do not |didn't |did not )(?:got|get|felt|feel|was|getting) ${symptom} (?:after|from|when|whenever)\b`,
  ),
  /\b(?:threw up|vomited|throwing up|vomiting) (?:after|from|when|whenever)\b/,
  /\b(?:gives?|gave|causes?|caused|triggers?|triggered) (?:me )?(?:an? )?(?:reaction|stomach ?ache|nausea|trouble)\b/,
];

function describesReaction(text: string) {
  return reactionCues.some((cue) => cue.test(text));
}

export function reactionWarning(text: string) {
  if (!describesReaction(text)) return;
  const clauses = text.split(/\s*[,;.!?](?!\d)\s*/).filter(Boolean);
  const warnings = clauses.filter(describesReaction);
  const unresolved = { kind: "unverified" } as const;
  if (warnings.length !== 1) return unresolved;
  // Identify the trigger only inside the reaction clause. In particular,
  // "sesame ... , order egg rice" must never resolve to an egg exclusion.
  const warning = canonicalizeAllergens(warnings[0]);
  const trigger =
    warning.split(adverseReaction)[1]?.trim() ??
    warning.match(
      /^(?:eating |having )?([a-z]+(?: [a-z]+)?) (?:makes?|made|gives?|gave|causes?|caused|triggers?|triggered|upsets?|hurts?|doesn't|don't|does not|do not|closes?|tightens?)\b/,
    )?.[1];
  if (
    !trigger ||
    !Object.values(allergies).some(
      (pattern) => pattern.exec(trigger)?.[0] === trigger,
    ) ||
    /\b(?:and|or|also|but|except|without|no|avoid|under|within|order|add)\b/.test(
      warning,
    )
  )
    return unresolved;

  // Only a separate explicit request may continue. A reaction on its own,
  // a bare food name or a "yes" must never be treated as an order.
  const rest = clauses.filter((c) => c !== warnings[0]);
  const request =
    rest.length === 1 &&
    /^(?:please )?(?:order|add|get me|bring me|show me|suggest|recommend) .+/.test(
      rest[0],
    )
      ? rest[0]
      : undefined;
  return { kind: "ingredient", labels: excluded(trigger), request } as const;
}

// Resolve the scope of a negation before scanning for positive spice words.
// "Less spicy" remains a relative edit and uses the previous dish's level.
export const avoidHeat =
  /\b(?:(?:not|non|no|nothing|avoid|skip|exclude|without|except|anything but|stay away from|can't (?:eat|handle|tolerate)|cannot (?:eat|handle|tolerate)) (?:anything |something |any |the )?(?:too |very |really |overly |extra )?(?:spicy|spice|chill?(?:i|ies)|heat)|not (?:too )?hot|(?:spicy|teekha|tikha) nahi)\b/;

// Check the source before normalized hyphens, punctuation or a batch split
// can turn an invalid amount into a valid-looking item count.
const negative = new RegExp(
  String.raw`(?:^|[\s,:=])(?:[-−]\s*|(?:minus|negative)\s+)(?:` +
    amount +
    String.raw`|zero)\b`,
);
const alternatives = new RegExp(
  String.raw`\b` + amount + String.raw` or ` + amount + String.raw`\b`,
);
export function requestConflict(message: string, text: string) {
  const raw = message.toLowerCase();
  const timeUnit = String.raw`(?:mins?|minutes?|hours?)`;
  if (
    /\b0+\s*(?:mins?|minutes?|hours?)\b/.test(text) ||
    new RegExp(
      negative.source + String.raw`\s*` + timeUnit + String.raw`\b`,
    ).test(raw)
  )
    return "How many minutes can you allow for delivery? Please give a positive time.";
  // Decimal prices and star ratings are different from fractional servings.
  const portions = text
    .replace(
      /(?:₹|rs\.?|inr|rated|rating|under|below|budget|up to|at most|max(?:imum)?)(?: above| over| at least)?\s*\d+\.\d+\b(?!\s*(?:plates?|servings?|portions?))/g,
      " ",
    )
    .replace(/\b\d+\.\d+\s*(?:rupees|rs|stars?)\b/g, " ")
    .replace(
      /\b(?:spice(?: level)?|heat|level) (?:0|zero)\b|\b(?:0|zero) (?:spice|heat|chill?i|sugar|calories)\b/g,
      " ",
    );
  if (
    negative.test(raw) ||
    /\b(?:zero|0+)\b|\d+\s*\/\s*\d+|\d*\.\d+\b|[¼½¾⅓⅔]|\b(?:half|quarter) (?:a |an |of )?(?:plate|portion|serving|bowl|piece)\b/.test(
      portions,
    ) ||
    alternatives.test(portions) ||
    /\b\d+\s*[-–]\s*\d+\s+(?:plates?|portions?|servings?)\b/.test(raw)
  )
    return "How many would you like? Please use one whole number from 1 to 100 for each dish.";
  // Remove every negative phrase before looking for a positive preference.
  // "not too spicy" alone has no competing positive request.
  const positive = text.replace(new RegExp(avoidHeat.source, "g"), " ");
  if (
    (positive !== text || /\bmild\b/.test(text)) &&
    /\bspicy\b/.test(positive.replace(/\bless spicy\b/g, " "))
  )
    return "Would you prefer mild food or something spicy?";
}

// Match a whole preference, so "order dosa", "less spicy" and "make it
// mild" still reach the order, relative-change and cart-edit handlers.
export function spicePreference(text: string) {
  const phrase = text
    .replace(/[.!]+$/, "")
    .replace(/^please[, ]+|[, ]+please$/g, "")
    .trim();
  const rest = phrase.replace(avoidHeat, "").trim();
  if (
    rest !== phrase &&
    (/^(?:i(?:(?:'d| would) rather)? ?)?(?:food|dishes|meals)?$/.test(rest) ||
      // Extra constraints are recorded before the dialogue acts. They
      // don't turn a preference into an order or an approval.
      (/^[,;.]|^(?:food|meals|dishes)?\s*(?:and |but )?(?:without|no|under|within|i am|i'm)\b/.test(
        rest,
      ) &&
        !food(rest) &&
        !requesting.test(rest) &&
        !/\b(?:order|add|swap|change|make|replace|recommend|spicy|hot|less|more|something|anything|lunch|dinner|breakfast|snack|dessert|meal)\b/.test(
          rest,
        )))
  )
    return "mild";
  const preference = phrase.match(
    /^(?:i (?:prefer|like|love)(?: it)?|keep (?:it|things|my food)) (mild|spicy)(?: food| dishes| meals)?(?:[, ]+(?:(?:and|but) )?(?:no|without|under|within) .+)?$/,
  );
  if (
    preference &&
    (rest !== phrase || food(phrase) || requesting.test(phrase))
  )
    return;
  if (preference) return preference[1] === "mild" ? "mild" : "spicy";
}

// Check every item in a declared allergy list. One known label must not
// make an unsupported second allergy look safe.
export function unverifiedAllergy(text: string) {
  text = canonicalizeAllergens(text);
  const prefixes = text.matchAll(
    /\b(?:allergic to|allerg(?:y|ies) to|(?:cannot|can't) (?:have|eat|tolerate)|intolerant to)\s+(.+?)(?=[.!?;]|\b(?:under|within|but|please|order|get me|i want|i am|for|with|from)\b|$)/g,
  );
  const suffixes = text.matchAll(
    /\b(?:i have|i've got|i suffer from|i have got)\s+(?:an?\s+)?([^.!?;]+?)\s+allerg(?:y|ies)\b/g,
  );
  for (const [, clause] of [...prefixes, ...suffixes]) {
    const terms = clause
      .split(/\s*(?:,|\/|&|\+|\band\b|\bor\b)\s*/)
      .filter(Boolean);
    if (
      terms.some((term) => {
        // A compound food is not an ingredient label. For example, an
        // allergy to a whole dish can't be resolved by removing "egg".
        const named = food(term);
        if (named?.includes(" ") || (named && realDishName(named))) return true;
        return !Object.values(allergies).some((pattern) => pattern.test(term));
      })
    )
      return true;
  }
  return false;
}

const requesting =
  /\b(?:could i|can i|i(?:'d| would) (?:love|like)|i want|i need|i'll have|get|give|bring|order|add|suggest|show|find|have|craving|fancy)\b/;

function mentions(text: string, key: Profile["allergens"][number]) {
  return allergies[key].test(text);
}
export function allergenLabels(term: string) {
  const text = canonicalizeAllergens(term.toLowerCase());
  return allergy.options.filter((key) => mentions(text, key));
}
export function spiceAvoidance(term: string) {
  return /\b(?:spicy|spice|hot|chilli|chili)\b/.test(term.toLowerCase());
}

export function excluded(text: string) {
  text = canonicalizeAllergens(text).replace(
    /\b(?:(?:cannot|can't) (?:have|eat|tolerate)|intolerant to|leave out|omit|hold the|allerg(?:y|ies) to)\b/g,
    "without",
  );
  const result = new Set<Profile["allergens"][number]>();
  // Ordering a named dish is a request, not an allergy. Avoidance language
  // still excludes, and an unexplained leftover mention stays conservative.
  let unexplained = text;
  const wanted = food(text);
  const named = foodNames.some(
    (dish) => text === dish || (" " + text + " ").includes(" " + dish + " "),
  );
  // A catalogue dish name is a request even without "order" or "get".
  const dishRequest =
    (named || (!!wanted && requesting.test(text))) &&
    !/\b(?:don't|do not|never) want\b/.test(text);
  if (dishRequest && wanted) unexplained = unexplained.replaceAll(wanted, " ");
  for (const dish of foodNames) {
    if (dishRequest && text.includes(dish))
      unexplained = unexplained.replaceAll(dish, " ");
  }
  for (const key of allergy.options)
    if (mentions(unexplained, key)) result.add(key);
  for (const part of text.matchAll(
    /\b(?:no|without|allergic to|avoid|exclude)\s+([\w ,&/+]+?)(?=[.;!?]|\b(?:under|within|with|but|from|for|please|i am|and add)\b|$)/g,
  )) {
    for (const term of part[1].split(/\s*(?:,|\band\b|\bor\b)\s*/)) {
      for (const key of allergy.options)
        if (mentions(term, key)) result.add(key);
    }
  }
  if (
    result.has("tree_nut") &&
    /\bnuts?\b/.test(text) &&
    !/\btree nuts?\b/.test(text)
  )
    result.add("peanut");
  const veganSelf = text.replace(
    /\b(?:my|our|their|his|her)\s+(?:friend|wife|husband|partner|sister|brother|mother|father|mom|dad|kid|child|son|daughter|colleague|guest|family)s?\b.{0,40}?\b(?:vegan|plant based)\b/g,
    " ",
  );
  if (/\b(?:vegan|plant based)\b/.test(veganSelf)) {
    result.add("dairy");
    result.add("egg");
  }
  return [...result];
}

export function singularDishes(text: string) {
  return text.replace(
    /\b(biryani|dosa|idli|roll|salad|thali|paratha|burger|pizza|brownie|vada|tikka|jamun|samosa|jalebi)s\b/g,
    "$1",
  );
}

function food(text: string) {
  const cleaned = singularDishes(text)
    .replace(/[.,!?;:]/g, " ")
    .replace(/\s+/g, " ")
    .replace(
      /\b(?:no|without|avoid|allergic to|cannot have|leave out)\s+\w+|\b\w+ free\b/g,
      "",
    )
    .trim();
  const full = foodNames.find(
    (n) =>
      (" " + cleaned + " ").includes(" " + n + " ") ||
      cleaned.endsWith(" " + n) ||
      cleaned === n,
  );
  if (full) return full;
  const partial = cleaned.match(
    /\b(?:(?:chicken|paneer|egg|veg|mutton|prawn|fish|masala|dum|schezwan|hyderabadi)\s+)?(?:biryani|(?:fried|curd|yogurt|coconut|tomato|tamarind|garlic|saffron) rice|dosa|curry|noodles|salad|tikka|thali|roll|rice|bhaji|chaat|vada|khichdi|idli|upma|manchurian|paneer|brownie|sambar|chicken|prawn|fish|egg|mutton|dal|paratha|puri|chai|pizza|burger|pasta|sushi|naan|sandwich|tacos?|custard|jamun|chikki|chocolate cake|ice cream|cakes?|cookies?|donuts?|doughnuts?|jalebi|halwa|kheer|kulfi|pudding|lassi|milkshake|pastry|waffles?)\b/,
  );
  return partial?.[0].replace(/^veg (?=biryani$)/, "");
}

// Don't let a price/ETA alone turn an unknown named dish into "anything".
function requestedName(body: string) {
  const subject = body.replace(
    /^(?:please )?(?:order|add|bring me|get me|give me|i want|i need|i'd like)\s+/,
    "",
  );
  if (subject === body) return undefined;
  const words = subject
    .split(
      /[,₹.]|\b(?:under|within|below|for|at|up to|in|without|with|no|budget|less than|please)\b/,
    )[0]
    .replace(/^(?:[0-9]+|one|two|three|a|an|some|the)\s+/, "")
    .replace(
      /\b(?:something|anything|food|spicy|mild|hot|veg|vegetarian|nonveg|jain|vegan|quick|fast|light|cheap|lunch|dinner|breakfast|meal|dish|snack|tasty|nice|good|that|arrives|today|me|ready|delivered|rupees)\b/g,
      " ",
    )
    .trim();
  return /^[a-z][a-z ']{1,99}$/.test(words) ? words : undefined;
}

export function relativeQuantity(text: string) {
  const scale = text.match(
    /^(?:please )?(double|triple)(?: it| that| the quantity| my order)?(?: please)?[.!]?$/,
  );
  if (scale) return { factor: scale[1] === "double" ? 2 : 3, delta: 0 };
  const extra = text.match(
    /^(?:please )?(?:add |get me )?(?:(\d+|one|two|three|four|five) more|another(?: one)?)(?: please)?[.!]?$/,
  );
  if (extra) return { factor: 1, delta: extra[1] ? count(extra[1]) : 1 };
  return undefined;
}
export function statedDiet(text: string): Plan["diet"] {
  const self = text.replace(
    /\b(?:my|our|their|his|her)\s+(?:friend|wife|husband|partner|sister|brother|mother|father|mom|dad|kid|child|son|daughter|colleague|guest|family)s?\b.{0,40}?\b(?:is|are|follows?|eats?)\s+(?:a\s+)?(?:jain|eggetarian|non[- ]?veg(?:etarian)?|veg(?:etarian|gie|an)?|plant based|meatless)\b/g,
    " ",
  );
  if (
    /\b(?:jain)\b/.test(self) &&
    !/\b(?:not|never|no longer)\s+(?:a\s+)?jain\b/.test(self)
  )
    return "jain";
  if (
    /\b(?:(?:without|avoid|no) (?:any )?(?:non ?veg(?:etarian)?|meat)|meatless|meat free|plant based)\b/.test(
      self,
    )
  )
    return "veg";
  if (
    /\beggetarian\b/.test(self) &&
    !/\b(?:not|never|no longer)\s+(?:an?\s+)?eggetarian\b/.test(self)
  )
    return "eggetarian";
  if (
    /\b(?:not|never|no longer)\s+(?:a\s+)?(?:veg(?:etarian|gie)?|vegan)\b/.test(
      self,
    )
  )
    return undefined;
  if (
    /\b(?:(?:avoid|don't eat|do not eat) meat|veg(?:etarian|gie)?|vegan|shakahari)\b/.test(
      self.replace(/\bnon ?veg(?:etarian)?\b/g, ""),
    )
  )
    return "veg";
  return undefined;
}

export function parseLocal(message: string): Plan {
  return parseRequest(message).plan;
}

export function parseRequest(
  message: string,
  descriptive = false,
): {
  plan: Plan;
  craving?: Craving;
} {
  let craving: Craving | undefined;
  const text = normalize(message)
    .replace(/[.!?]/g, (m) => (m === "." ? "." : " "))
    .replace(/\.$/, "")
    .trim();
  const p: Plan = { action: "add" };
  const meal = text.match(
    /\b(breakfast|lunch|snack|dinner)\b/,
  )?.[1] as Plan["meal"];
  if (meal) p.meal = meal;
  else if (
    /\b(?:for right now|what should i eat now|for this time of day)\b/.test(
      text,
    )
  )
    p.meal = indiaMeal();
  const removed = excluded(text);
  if (removed.length) p.exclude_allergens = removed;
  const diet = statedDiet(text);
  if (diet) p.diet = diet;

  const caps = text.matchAll(
    /\b(under|below|less than|within|up to|at most|no more than|budget|limit|cap|max(?:imum)?|spend|total|i only have|i have only|cannot exceed|must cost|combined cost)(?: total| budget)?(?: of| is|:| comes to| should be| must be)?\s*(?:(?:rs\.?|inr|₹)\s*)?(\d+)(?!\d|\s*(?:mins?|minutes?|hours?|people|portions|plates|items|servings|dishes)\b)/g,
  );
  const amounts = Array.from(caps, ([, kind, n]) =>
    Math.max(
      0,
      Number(n) - Number(["under", "below", "less than"].includes(kind)),
    ),
  );
  for (const m of text.matchAll(
    /(?:₹|rs\.?|inr)\s*(\d+)|(\d+)\s*(?:rupees|ke andar|bucks|rs\b|max(?:imum)?\b|total\b|all in\b|or less\b)|\bfor\s+(\d{3,})(?!\d|\s*(?:people|portions|minutes)\b)/g,
  )) {
    amounts.push(Number(m[1] ?? m[2] ?? m[3]));
  }
  for (const m of text.matchAll(
    /(<=?|≤)\s*(?:₹|rs\.?|inr)?\s*(\d+)(?!\d|\s*(?:min|hour))/g,
  ))
    amounts.push(Math.max(0, Number(m[2]) - Number(m[1] === "<")));
  if (amounts.length) p.max_total = Math.min(...amounts);
  for (const [, strict, duration, unit] of text.matchAll(
    /(?:(under|below|less than)\s+)?(\d+)\s*(min(?:ute)?s?|hours?)\b/g,
  )) {
    const minutes =
      Number(duration) * (unit.startsWith("h") ? 60 : 1) - Number(!!strict);
    p.max_eta_minutes = Math.min(p.max_eta_minutes ?? Infinity, minutes);
  }
  const rating = text.match(
    /(?:rating|rated)\s*(?:above|over|at least)?\s*(\d(?:\.\d)?)/,
  );
  if (rating) p.min_rating = Number(rating[1]);
  if (avoidHeat.test(text)) p.max_spice = 1;
  else if (/\b(?:less spicy|milder|kam teekha)\b/.test(text)) p.milder = true;
  else if (/\bmild\b/.test(text)) p.max_spice = 1;
  else if (/\b(?:spicy|hot|teekha|teekhi|tikha)\b/.test(text)) p.min_spice = 4;
  const restaurant =
    text.match(/\bfrom\s+([a-z][a-z ]*?\s+\d+)\b(?!\s*(?:min|rupees))/) ??
    text.match(
      /\bfrom\s+([a-z][a-z ']*?)(?=\s+(?:under|within|without|for|in|with)\b|[!,.?]|$)/,
    );
  if (restaurant) p.restaurant = restaurant[1];
  const body = text
    .replace(restaurant?.[0] ?? "", "")
    .replace(/[,!?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cuisine =
    body.match(/\bdesserts?\b/)?.[0] ??
    body.match(
      /\b(north indian|south indian|chinese|street food|seafood|healthy|light)\b/,
    )?.[0];
  if (cuisine)
    p.cuisine =
      cuisine === "light"
        ? "healthy"
        : cuisine === "dessert"
          ? "desserts"
          : cuisine;

  const edit =
    body.match(
      new RegExp("^((?:go )?back to)(?: just)? (" + amount + ")(?: please)?$"),
    ) ??
    body.match(
      new RegExp(
        String.raw`\b(?:make|set|change)\s+((?:(?!\b(?:under|within|below|budget|total|limit|for)\b).)+?)\s+(?:to\s+)?(` +
          amount +
          String.raw`)\b(?!\s*(?:minutes?|mins?|hours?|rupees)\b)`,
      ),
    );
  const portions = body.match(
    new RegExp(
      "\\b(" +
        amount +
        ")\\s+(?:plates?|portions?|servings?|bowls?|pieces?)\\b",
    ),
  );
  const diners = descriptive
    ? body.match(
        new RegExp(
          "\\b(" + amount + ")\\s+(?:people|diners|of us|guests|persons)\\b",
        ),
      )
    : undefined;
  const quantity =
    portions ??
    diners ??
    body.match(
      new RegExp(
        String.raw`(?:^|(?:order|add|suggest|recommend|get(?: me)?|bring me|want|for|need|give me|i(?:'d| would) like|i(?:'ll| will) have)\s+)(` +
          amount +
          String.raw`)\b(?!\s*(?:minutes?|mins?|hours?|rupees)\b)`,
      ),
    );
  if (
    quantity &&
    !(
      quantity[0].trim().startsWith("for ") &&
      count(quantity[1]) === p.max_total
    )
  )
    p.quantity = count(quantity[1]);
  if (
    (p.max_spice !== undefined || p.min_spice !== undefined) &&
    /\b(?:(?:make|change|switch) (?:it|that|this|the \w+)|instead)\b/.test(
      body,
    ) &&
    !edit
  ) {
    p.action = "swap";
    if (/\b(?:make|change) (?:the|my)\b/.test(body)) p.target = food(body);
    else p.query = food(body);
  } else if (edit) {
    p.action = "quantity";
    p.quantity = count(edit[2]);
    p.target = food(edit[1]);
  } else if (
    /\b(?:swap|replace|switch)\b/.test(body) ||
    (p.milder && !food(body))
  ) {
    p.action = "swap";
    const parts = body.split(/\s+(?:for|with|to|instead of)\s+/);
    p.target = food(parts[0]);
    p.query = parts[1] ? food(parts[1]) : undefined;
  } else {
    if (p.milder) p.max_spice = 1;
    p.query = food(body);
    // An unquantified category can describe a craving. Keep an explicit
    // portion ("a", "one", a count) on the existing cart-preview path.
    const dessertCraving =
      /\b(?:something|anything|some|kuch) desserts?\b/.test(body) ||
      (/^(?:please )?desserts?\b/.test(body) && !p.quantity && !p.query);
    const mood = inferCraving(body) ?? (dessertCraving ? "dessert" : undefined);
    if (mood === "sugarLimit" || mood === "ambiguous") {
      craving = mood;
    } else if (mood && !p.query) {
      const dessert = mood === "dessert" || mood === "chocolate";
      craving = mood;
      if (dessert) {
        p.cuisine = "desserts";
        if (mood === "chocolate") p.query = "chocolate";
        if (
          p.min_spice !== undefined ||
          (cuisine && !["light", "dessert", "desserts"].includes(cuisine))
        )
          craving = "ambiguous";
      } else if (mood === "street" || mood === "healthy") {
        const target = mood === "street" ? "street food" : "healthy";
        if (p.cuisine && p.cuisine !== target) craving = "ambiguous";
        else p.cuisine = target;
      } else if (mood === "spicy") p.min_spice = 4;
      else if (mood === "mild") {
        p.max_spice = 1;
        p.min_spice = undefined;
        if (cuisine === "light") p.cuisine = undefined;
      }
    }
    if (
      !descriptive &&
      !craving &&
      !p.query &&
      !p.cuisine &&
      !p.restaurant &&
      !removed.length
    )
      p.query = requestedName(body);
    if (
      (craving ||
        /\b(?:recommend|suggest|show|options|find|browse|what can|what do|what should i eat|do you have|can you recommend|feel like|craving|crave|in the mood|fancy|longing for)\b/.test(
          body,
        )) &&
      !/\b(?:order|add)\b/.test(body)
    )
      p.action = "suggest";
    if (!hasCriteria(p)) p.action = "clarify";
  }
  if (
    portions &&
    !p.query &&
    !p.cuisine &&
    !p.restaurant &&
    !p.meal &&
    !/\b(?:order|something|anything|food)\b/.test(body)
  )
    p.action = "quantity";
  if (relativeQuantity(text)) p.action = "quantity";
  return { plan: p, craving };
}
export function multipleDishes(text: string) {
  return (
    normalize(text)
      .split(/\s+(?:and|or|plus)\s+|,\s*/)
      .filter((part) => food(part)).length > 1
  );
}
export function hasCriteria(p: Plan) {
  return !!(
    p.query ||
    p.meal ||
    p.restaurant ||
    p.cuisine ||
    p.diet ||
    p.min_spice ||
    p.max_spice !== undefined ||
    p.max_total !== undefined ||
    p.max_eta_minutes ||
    p.min_rating
  );
}
// Combine independent constraints conservatively. A model can refine a
// search, but cannot erase an explicit limit found in the user's words.
export function combine(base: Plan, next: Plan): Plan {
  const result = { ...next };
  for (const k of ["max_total", "max_eta_minutes", "max_spice"] as const) {
    if (base[k] !== undefined)
      result[k] = Math.min(base[k], next[k] ?? Infinity);
  }
  for (const k of ["min_spice", "min_rating"] as const) {
    if (base[k] !== undefined) result[k] = Math.max(base[k], next[k] ?? 0);
  }
  if (base.diet) result.diet = stricter(base.diet, next.diet ?? "nonveg");
  result.exclude_allergens = [
    ...new Set([
      ...(base.exclude_allergens ?? []),
      ...(next.exclude_allergens ?? []),
    ]),
  ];
  return result;
}
