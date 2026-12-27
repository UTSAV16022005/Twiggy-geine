import { comparisons } from "../semantics.ts";
import { foodNames } from "../catalogue.ts";
import type { FoodStyle, Preferences } from "../contracts.ts";
import type { Interpretation } from "./loop.ts";
import { allergenLabels, parseRequest } from "./intent.ts";

// Match whole catalogue terms only. Do not consume the text that states
// allergies, amounts or action verbs. These go to the regular parser.
const vocabulary = new Set([
  "indian",
  "north indian",
  "south indian",
  "chinese",
  "street food",
  "seafood",
  "desserts",
  "healthy",
  "biryani",
  ...foodNames,
  ...foodNames.flatMap((n) =>
    n.split(" ").filter((word) => word.length >= 3 && word !== "veg"),
  ),
]);
const aliases: Record<string, string> = {
  desi: "indian",
  dessert: "desserts",
  sweets: "desserts",
  biryanis: "biryani",
  dosas: "dosa",
  idlis: "idli",
  parathas: "paratha",
};
const named = [...vocabulary, ...Object.keys(aliases)]
  .filter((t) => !allergenLabels(t).length && /^[a-z ]+$/.test(t))
  .sort((a, b) => b.length - a.length)
  .join("|");
const trailingNegative = new RegExp(
  "\\b(" +
    named +
    ")\\s+(?:isn't|is not|aren't|are not)\\s+(?:what i (?:want|feel like|fancy)|(?:for me|my (?:thing|choice|preference)))\\b",
  "g",
);
const negative =
  "(?:anything but|except(?: for)?|apart from|other than|excluding|exclude|skip|without|avoid|no more|no|not|bored (?:of|with)|tired of|sick of|fed up with|had enough of|not in the mood for|not a fan of|not feeling)";
const avoided = new RegExp(
  "\\b" +
    negative +
    "\\s+(?:any |the |more )?(" +
    named +
    ")\\b((?:\\s*(?:,|and\\b|or\\b)\\s*(?:" +
    named +
    ")\\b)*)",
  "g",
);

export function knownAvoid(text: string) {
  const name = text.trim().toLowerCase();
  const key = aliases[name] ?? name;
  return vocabulary.has(key) && !allergenLabels(key).length ? key : undefined;
}
const descriptions: [FoodStyle, RegExp][] = [
  ["indian", /\b(?:desi|indian|hindustani)\b/],
  [
    "comfort",
    /\b(?:comfort(?:ing)?|homestyle|home style|home cooked|ghar (?:ka|jaisa)|like home|cosy|cozy|soothing|reminds? me of home)\b/,
  ],
  [
    "filling",
    /\b(?:hearty|filling|substantial|satisfying|big appetite|fill me up|keep me full|proper meal|famished|ravenous|starving|very hungry|super hungry|really hungry)\b/,
  ],
  [
    "fresh",
    /\b(?:refreshing|zesty|fruity|fresh tasting|cooling|something fresh)\b/,
  ],
  ["crisp", /\b(?:crunchy?|crispy?|something that crunches|crispiness)\b/],
  [
    "handheld",
    /\b(?:on the go|hand ?held|finger food|without (?:a )?(?:fork|spoon|cutlery|utensils)|eat (?:while|on my way)|eat with (?:my )?hands|one hand|easy to carry|grab and go|portable)\b/,
  ],
  [
    "light",
    /\b(?:eat clean|eating clean|clean eating|clean meal|not (?:too )?heavy|won't weigh me down|lighter side|light on (?:my |the )?stomach|light bite|something light|light meal)\b/,
  ],
  [
    "mild",
    /\b(?:(?:won't|shouldn't|doesn't|should not|will not|does not) (?:burn|set)|without (?:the |any )?(?:burn|heat|chilli|chili)|easy on (?:the )?(?:chill?i|heat|spice)|no heat|can't handle (?:the )?(?:heat|spice)|nothing (?:too )?(?:spicy|hot)|gentle on (?:my |the )?(?:tongue|palate)|not (?:too )?hot)\b/,
  ],
  [
    "spicy",
    /\b(?:pack(?:s)? a punch|with a kick|make me sweat|lots of heat|burn my (?:mouth|tongue)|extra heat|chill?i kick|turn up the heat|set my (?:mouth|tongue) on fire)\b/,
  ],
];
const affordable =
  /\b(?:broke|affordable|cheap(?:est)?|low cost|inexpensive|economical|budget friendly|pocket friendly|easy on (?:my |the )?(?:wallet|pocket)|on a (?:tight )?budget|save money|(?:short|low) on (?:cash|money)|no (?:cash|money) to spare|money is tight|won't break the bank|student budget)\b/;
const urgent =
  /\b(?:asap|in a (?:hurry|rush)|as (?:fast|soon) as possible|fastest|quickest|quick delivery|short on time|can't wait|running late|no time to wait|least waiting|quick bite|something (?:quick|fast)|arrive quickly)\b/;
const group =
  /\b(?:(?:friends|guests|family|people|colleagues|visitors) (?:(?:are|is) )?(?:coming|visiting|dropping|joining|here)|having (?:some )?(?:friends|guests|people) over|feed (?:a |my |the )?(?:crowd|group|family|team|friends)|for (?:a |my |the )?(?:group|crowd|whole team|family|friends|guests)|hosting (?:a |some )?(?:party|friends|guests|dinner)|group meal|party food)\b/;
const surprise =
  /\b(?:surprise me|you (?:pick|choose|decide)|you(?:'re| are) (?:picking|choosing|deciding)|pick (?:something )?for me|your choice|chef's choice|dealer's choice|choose for me|anything you (?:like|recommend))\b/;
const similar = new RegExp(
  "\\b(?:similar to|(?:something|anything|food|dish|snack|meal) like|alternative to|version of|substitute for|in the style of)\\s+(?:a |an )?(" +
    comparisons.filter((t) => /^[a-z ]+$/.test(t)).join("|") +
    ")s?\\b",
);

export type Meaning = {
  text: string;
  preferences: Preferences;
  group: boolean;
  budget: boolean;
  question?: string;
  comparison?: string;
};

export function understand(
  text: string,
  model?: Interpretation,
  prior?: Meaning,
): Meaning | undefined {
  const omit = new Set<string>(prior?.preferences.omit);
  const styles = new Set<FoodStyle>(prior?.preferences.styles);
  let question: string | undefined;
  let clean = text
    .replace(trailingNegative, "avoid $1")
    .replace(avoided, (_match, first: string, rest: string) => {
      for (const item of [
        first,
        ...rest.split(/\s*(?:,|\band\b|\bor\b)\s*/),
      ].filter(Boolean)) {
        const term = knownAvoid(item);
        if (term) omit.add(term);
      }
      return " ";
    });
  clean = clean.replace(/\b(?:anything but|except|avoid) spicy\b/g, "no heat");
  const comparison = clean.match(similar)?.[1] ?? prior?.comparison;
  if (comparison) {
    if (comparison === "pizza") styles.add("flatbread");
    clean = clean.replace(similar, " ");
  }
  if (
    /\b(?:similar to|(?:something|anything|food|dish|snack|meal) like|alternative to|substitute for)\s+(?!home\b|my\b)[a-z]+/.test(
      clean,
    )
  )
    question = "Which dish or flavour should I use for the comparison?";
  const signals = clean.replace(
    /\b(?:north|south) indian\b|\bfrom [a-z][a-z ]*? \d+\b/g,
    " ",
  );
  for (const [style, pattern] of descriptions) {
    if (!pattern.test(signals)) continue;
    if (
      style === "spicy" &&
      styles.has("mild") &&
      /\b(?:won't|shouldn't|doesn't|should not|will not|does not) (?:burn|set)/.test(
        signals,
      )
    )
      continue;
    styles.add(style);
  }
  const budget = affordable.test(signals) || !!prior?.budget;
  const fast = urgent.test(signals) || prior?.preferences.priority === "speed";
  const headcount =
    /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:people|diners|of us|guests|persons)\b/.test(
      signals,
    );
  // A party size alone does not turn a direct dish request into browsing.
  const party =
    group.test(signals) ||
    !!prior?.group ||
    (headcount && !parseRequest(clean, true).plan.query);
  const delegate = surprise.test(signals);
  for (const avoid of model?.avoids ?? []) {
    const term = knownAvoid(avoid);
    if (
      term &&
      new RegExp("\\b" + avoid.trim().toLowerCase() + "\\b").test(text)
    )
      omit.add(term);
  }
  if (
    omit.has("desserts") &&
    /^(?:please )?(?:avoid|no|skip|without|not(?! in the mood))\b/.test(text) &&
    !clean.replace(/\bplease\b|[.!?,]/g, "").trim()
  )
    question = "Which dish or cuisine would you prefer instead?";
  const local = !!(
    prior ||
    comparison ||
    styles.size ||
    omit.size ||
    budget ||
    fast ||
    party ||
    delegate
  );
  const openEnded =
    model?.meaning &&
    !local &&
    !/\b(?:order|add|swap|replace|change|make it|remove|cancel|approve|confirm|cart)\b/.test(
      text,
    );
  if (openEnded && model?.meaning) {
    const literal = parseRequest(text, true);
    if (literal.plan.query || literal.plan.cuisine || literal.craving) {
      // A provider may invent a style for an explicit request. Keep the
      // user's dish and use only read-only search for a suggestion.
      if (literal.plan.action === "suggest")
        return { text, preferences: {}, group: false, budget: false };
      return;
    }
    if (model.meaning.confidence === "uncertain")
      question = "What kind of dish or flavour do you have in mind?";
    else for (const style of model.meaning.styles) styles.add(style);
  }
  if (
    /\b(?:except|apart from|excluding|other than|anything but|bored of|tired of|fed up with)\s+[a-z]+/.test(
      clean,
    )
  )
    question = "Which menu dish or cuisine should I leave out?";
  if (local || styles.size) {
    // Menu labels cannot establish that a dish is free of an unlisted ingredient.
    for (const [, term] of clean.matchAll(
      /\b(?:without|avoid|exclude|leave out|no)\s+(?:any |the |a )?([a-z]+)/g,
    )) {
      if (
        !allergenLabels(term).length &&
        !/^(?:money|cash|burn|heat|spice|chill?i|fork|spoon|cutlery|utensils|time|more|problem|preference|rush|restrictions|limit|need|thanks|nuts)$/.test(
          term,
        )
      ) {
        question =
          "I can’t check that exclusion against the menu. Which specific dish or cuisine should I leave out?";
      }
    }
  }
  if (
    /\b(?:low on oil|oil free|low calorie|low fat|fat free|low sodium|low carb)\b/.test(
      signals,
    )
  )
    question =
      "The menu has no nutrition or oil measurements. Which dish or cuisine would you like to check?";
  if (!local && !styles.size && !question) return;
  if (
    styles.has("mild") &&
    (styles.has("spicy") || /\b(?:very|extra) spicy\b/.test(clean))
  )
    question = "Would you prefer mild food or something spicy?";
  if (styles.size > 6 || omit.size > 12)
    question = "Which preferences should I start with?";
  if (styles.has("mild"))
    clean = clean.replace(
      /\b(?:nothing (?:too )?(?:hot|spicy)|not (?:too )?hot)\b/g,
      " ",
    );
  const preferences: Preferences = {
    similar_to: comparison,
    styles: [...styles],
    omit: [...omit],
    priority: budget ? "price" : fast ? "speed" : undefined,
  };
  return {
    text: clean,
    preferences,
    group: party,
    budget,
    question,
    comparison,
  };
}

export type MissingDetail = { meaning: Meaning; slot: "diners" | "budget" };

// A bare number is meaningful only when answering a specific question.
export function detailAnswer(text: string, prior?: MissingDetail) {
  if (!prior) return;
  if (prior.slot === "budget") {
    const amount = text.match(
      /^(?:about |around |rs\.? ?|₹\s*)?(\d{1,8})(?: rupees| rs| total)?(?=$|[.!?,]|\s+(?!min|hour|people|diners|plates))/,
    );
    if (amount) return "within " + amount[1] + text.slice(amount[0].length);
    if (/\b(?:under|budget|within|less than|up to|below|total)\b|₹/.test(text))
      return text;
  } else if (
    /^(?:(?:there are|we are|for|it's|just|about) )?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/.test(
      text,
    )
  ) {
    return text.replace(
      /^(?:(?:there are|we are|for|it's|just|about) )?/,
      "for ",
    );
  }
}
