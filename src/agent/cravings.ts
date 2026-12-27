// Label short descriptions, never dish IDs, restaurants or evaluation outcomes.
// A nearest-neighbour model fits these examples once, locally, at startup.
const examples = {
  dessert: [
    "sweet",
    "sweets",
    "sweetish",
    "sweety",
    "sweet tooth",
    "sweet treat",
    "sugary",
    "sugar craving",
    "sugar rush",
    "after dinner treat",
    "after meal treat",
    "desserty",
    "sweetness",
    "sweet dish",
    "sugary treat",
    "mithai",
    "meeta",
    "meethi",
  ],
  chocolate: [
    "chocolatey",
    "chocolaty",
    "chocolates",
    "chocolate",
    "choco",
    "choclate",
    "cocoa",
  ],
  healthy: [
    "nutritious",
    "nutritive",
    "healthiest",
    "nutrient rich",
    "wholesome",
    "healthier",
    "healthful",
    "health conscious",
    "clean eating",
    "eat clean",
    "balanced meal",
    "healthy eating",
  ],
  street: [
    "roadside",
    "street style",
    "street eats",
    "street snacks",
    "street snack",
    "streetfood",
    "chaat style",
    "hawker food",
  ],
  spicy: [
    "fiery",
    "extra chilli",
    "extra chili",
    "extra spicy",
    "lots of spice",
    "bring the heat",
    "spice kick",
  ],
  mild: [
    "gentle spice",
    "low spice",
    "low heat",
    "zero heat",
    "not too spicy",
    "little spice",
    "barely spicy",
    "light on spice",
    "less chilli",
    "less chili",
  ],
} as const;
type Label = keyof typeof examples;
export type Craving = Label | "ambiguous" | "sugarLimit";

// Word boundaries keep e.g. "sweet" apart from "unsweetened". A phrase
// window lets us match the description without treating prices as features.
function grams(phrase: string) {
  const padded = "^" + phrase + "$";
  const result = new Set<string>();
  for (let i = 0; i < padded.length - 2; i++)
    result.add(padded.slice(i, i + 3));
  return result;
}
function fit(data: typeof examples) {
  const rows = Object.entries(data).flatMap(([label, phrases]) =>
    phrases.map((phrase) => ({
      label: label as Label,
      phrase,
      length: phrase.split(" ").length,
      features: grams(phrase),
    })),
  );
  const byLength = new Map<number, typeof rows>();
  for (const row of rows) {
    const group = byLength.get(row.length) ?? [];
    group.push(row);
    byLength.set(row.length, group);
  }
  return (words: string[], start: number) => {
    let best: { label: Label; length: number; score: number } | undefined;
    for (const [length, group] of byLength) {
      if (start + length > words.length) continue;
      const phrase = words.slice(start, start + length).join(" ");
      const features = grams(phrase);
      for (const row of group) {
        if (Math.abs(phrase.length - row.phrase.length) > 2) continue;
        let overlap = 0;
        for (const g of features) if (row.features.has(g)) overlap++;
        const score = overlap / Math.sqrt(features.size * row.features.size);
        // Short strings are particularly easy to confuse. Prefer specificity
        // for equally good matches such as "sweet" and "sweet tooth".
        if (score < (phrase.length < 6 ? 1 : 0.81)) continue;
        if (
          !best ||
          score > best.score ||
          (score === best.score && length > best.length)
        )
          best = { label: row.label, length, score };
      }
    }
    return best;
  };
}
const classify = fit(examples);

export function inferCraving(body: string): Craving | undefined {
  if (
    /\b(?:sugar ?free|sugarless|no (?:added )?sugar|without (?:added )?sugar|low (?:in )?sugar|less sugar|unsweetened|diabetic friendly)\b/.test(
      body,
    )
  )
    return "sugarLimit";
  if (
    /\b(?:no|not|nothing|skip|avoid|without|less|never|don't want|not in the mood for|anything but|except|other than|stay away from)\s+(?:(?:any|too|anything|something|more|very|really|a)\s+)*(?:sweet\w*|desserts?|sugary|choc\w*|mithai)\b/.test(
      body,
    )
  )
    return "ambiguous";
  // A flavour in a named savoury preparation is not a dessert request.
  if (
    /\b(?:chocolate (?:drinks?|beverages?|shake|milk|juice|soda|coffee)|sweet (?:corn|potato(?:es)?|lime|and sour|& sour|chilli|chili|sour|lassi|drinks?|beverages?|tea|juice|soda|coffee|corner))\b/.test(
      body,
    )
  )
    return "ambiguous";
  const words = body.replace(/([a-z])\1{2,}/g, "$1$1").match(/[a-z']+/g) ?? [];
  const labels = new Set<Label>();
  for (let i = 0; i < words.length; i++) {
    const match = classify(words, i);
    if (!match) continue;
    if (
      /\b(?:no|not|nothing|skip|avoid|without|never|don't)\s+(?:(?:any|too|anything|something|very|really|a)\s+)*$/.test(
        words.slice(Math.max(0, i - 4), i).join(" ") + " ",
      )
    )
      return "ambiguous";
    labels.add(match.label);
    i += match.length - 1;
  }
  if (labels.has("chocolate")) labels.delete("dessert");
  if (labels.size > 1) return "ambiguous";
  return [...labels][0];
}
