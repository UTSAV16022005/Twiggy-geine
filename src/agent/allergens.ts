import type { Profile } from "../contracts.ts";

export type Allergen = Profile["allergens"][number];

// One vocabulary for exact menu exclusions and spelling candidates.
// Only literal aliases from this table enter the regular expressions.
const terms: Record<Allergen, string[]> = {
  peanut: [
    "peanut",
    "peanuts",
    "groundnut",
    "groundnuts",
    "moongphali",
    "mungfali",
    "moongfali",
  ],
  tree_nut: [
    "tree nut",
    "tree nuts",
    "nut",
    "nuts",
    "cashew",
    "cashews",
    "almond",
    "almonds",
    "walnut",
    "walnuts",
    "pistachio",
    "pistachios",
    "pecan",
    "pecans",
    "hazelnut",
    "hazelnuts",
  ],
  dairy: ["dairy", "milk", "lactose", "doodh", "dudh"],
  egg: ["egg", "eggs", "anda", "ande"],
  gluten: ["gluten", "wheat", "coeliac", "celiac"],
  shellfish: [
    "shellfish",
    "prawn",
    "prawns",
    "shrimp",
    "shrimps",
    "crab",
    "crabs",
    "lobster",
    "lobsters",
    "mussel",
    "mussels",
  ],
  soy: ["soy", "soya", "soybean", "soybeans"],
};
const vocabulary = new Map<string, Allergen>();
export const allergies = {} as Record<Allergen, RegExp>;
for (const label of Object.keys(terms) as Allergen[]) {
  const words = terms[label];
  allergies[label] = new RegExp("\\b(?:" + words.join("|") + ")\\b");
  for (const word of words) vocabulary.set(word, label);
}

// Existing unambiguous spellings also work as standalone chat replies.
const aliases = new Map(
  Object.entries({
    peanutz: "peanuts",
    peanutes: "peanuts",
    penuts: "peanuts",
    groundnutt: "groundnut",
    glutin: "gluten",
    wheet: "wheat",
  }),
);
export function canonicalizeAllergens(text: string) {
  return text.replace(/\b[a-z]+\b/g, (word) => aliases.get(word) ?? word);
}

// Optimal string alignment distance counts a swapped adjacent pair as one
// mistake. Only short, whole words in a restriction clause are compared.
function distance(a: string, b: string) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  rows[0] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      let cost = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cost = Math.min(cost, rows[i - 2][j - 2] + 1);
      rows[i][j] = cost;
    }
  }
  return rows[a.length][b.length];
}

const ordinary =
  /^(?:what|when|heat|meat|meal|sweet|daily|wheatgrass|more|wait|that|want|with|very|spicy|salt|sauce|soup|time|fast|food|milkshake|extra|butter|water|cream|whey|soda|corn|crabapple|please|none|order|anything|sugar)$/;
function nearest(word: string) {
  if (word.length < 4 || word.length > 13 || ordinary.test(word)) return;
  let best = 3;
  const choices = new Map<Allergen, string>();
  for (const [term, label] of vocabulary) {
    if (term.includes(" ") || Math.abs(term.length - word.length) > 2) continue;
    // Short names (egg, soy) are particularly easy to confuse.
    if (term.length < 5 && term[0] !== word[0]) continue;
    const edits = distance(word, term);
    if (edits > best || edits > 2) continue;
    if (
      edits === 2 &&
      (term.length < 5 || word.slice(0, 2) !== term.slice(0, 2))
    )
      continue;
    if (edits < best) {
      choices.clear();
      best = edits;
    }
    choices.set(label, term);
  }
  if (!choices.size) return;
  if (choices.size > 1) return "ambiguous" as const;
  const [label, term] = [...choices][0];
  return {
    label,
    term,
    confirm: best !== 1 || Math.min(word.length, term.length) < 5,
  };
}

const before =
  /\b(?:no|without|avoid|exclude|omit|hold|skip|leave out|(?:do not|don't|never) (?:want|add|include|eat|have)|allergic to|allerg(?:y|ies) to|intolerant to|sensitive to|react to|(?:can't|cannot) (?:eat|have|tolerate)|bina|bagair)\s+(?:(?:any|the|both|all)\s+)?$/i;
const after =
  /^(?:[- ]free\b|\s+(?:allerg(?:y|ies)|intolerance|sensitivity|nahi|nahin|nhi|mat dalna|se allergy|out of|lekunda|illade|illama|vendam|beda|vaddu|makes? me|gives? me)\b)/i;
const joined =
  /^(?:\s+products?)?\s*(?:,|&|\/|\+|(?:,\s*)?\b(?:and|or|aur)\b)\s*$/i;

export function resolveSpelling(input: string) {
  // A misspelled allergy cue still needs full ingredient verification.
  // Never guess the ingredient from a dish name.
  input = input.replace(/\bal[a-z]{2,9}ic(?=\s+to\b)/gi, (word) =>
    distance(word.toLowerCase(), "allergic") <= 3 ? "allergic" : word,
  );
  const corrected = new Set<Allergen>();
  const confirm = new Set<Allergen>();
  let ambiguous = false;
  let end = -1;
  const text = input.replace(
    /\b(?:(?:pea|ground|tree)[ -]nuts?|shell[ -]fish|soy[ -]beans?|[a-z]+)\b/gi,
    (raw: string, pos: number) => {
      const left = input
        .slice(Math.max(0, pos - 60), pos)
        .replace(/[’‘]/g, "'");
      const right = input.slice(pos + raw.length);
      if (!(
        before.test(left) ||
        after.test(right) ||
        (end >= 0 && joined.test(input.slice(end, pos)))
      ))
        return raw;
      const word = raw.toLowerCase().replace("-", " ");
      // An unknown entry can precede a second, recognisable exclusion.
      end = pos + raw.length;
      if (vocabulary.has(word)) return raw;
      const exact =
        aliases.get(word) ??
        word
          .replace(/^tree(nuts?)$/, "tree $1")
          .replace(/^(pea|ground|shell|soy) /, "$1");
      const match = vocabulary.has(exact)
        ? { label: vocabulary.get(exact)!, term: exact, confirm: false }
        : nearest(word);
      if (!match) return raw;
      if (match === "ambiguous") {
        ambiguous = true;
        return raw;
      }
      (match.confirm ? confirm : corrected).add(match.label);
      return match.term;
    },
  );
  return {
    text,
    corrected: [...corrected],
    confirm: [...confirm],
    ...(ambiguous ? { ambiguous: true } : {}),
  };
}

// Only an explicit, correctly spelled restriction resolves a question.
// A bare approval never confirms an ingredient or replays an earlier order.
export function namedExclusion(text: string) {
  return vocabulary.get(
    text
      .toLowerCase()
      .trim()
      .replace(/^(?:no|without|avoid|exclude|allergic to)\s+/, "")
      .replace(/[.!]$/, ""),
  );
}
