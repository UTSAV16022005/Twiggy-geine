import { normalize, reactionWarning } from "../src/agent/intent.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveSpelling, namedExclusion } from "../src/agent/allergens.ts";

test("allergen corrections handle insertions, deletions, substitutions and transpositions", () => {
  for (const [phrase, label] of [
    ["without peenuts", "peanut"],
    ["no gluetn", "gluten"],
    ["avoid gluteen", "gluten"],
    ["shell fish allergy", "shellfish"],
    ["allergic to almods", "tree_nut"],
    ["I cannot tolerate diary products", "dairy"],
    ["prawnz nahi", "shellfish"],
    ["no soyben", "soy"],
    ["pea nuts make me sick", "peanut"],
    ["no MOONGFAALI", "peanut"],
    ["glutten-free dosa", "gluten"],
  ]) {
    const result = resolveSpelling(phrase);
    assert.deepEqual(result.corrected, [label], phrase);
    assert.deepEqual(result.confirm, [], phrase);
  }
});

test("ambiguous short words need an exact ingredient reply, never a bare approval", () => {
  for (const [phrase, label] of [
    ["no soyy", "soy"],
    ["without dary", "dairy"],
    ["avoid gltn", "gluten"],
    ["no eggg", "egg"],
  ]) {
    const result = resolveSpelling(phrase);
    assert.deepEqual(result.corrected, [], phrase);
    assert.deepEqual(result.confirm, [label], phrase);
    assert.equal(namedExclusion("no " + label), label);
  }
  for (const reply of [
    "yes",
    "go ahead",
    "no soyy",
    "I don't know",
    "order soy",
    "no soy and order dosa",
  ])
    assert.equal(namedExclusion(reply), undefined, reply);
});

test("normal dishes, ordinary words and conversation controls are never auto-corrected", () => {
  for (const text of [
    "Order egg fried rice",
    "order prawn curry",
    "my food diary",
    "no heat",
    "nothing too spicy",
    "without onion",
    "no more orders",
    "avoid sweets",
    "clear cart",
    "yes",
    "I had a daily special",
    "please cancel it",
    "no peanut oil",
    "order masala dosa without dairy",
  ]) {
    assert.deepEqual(
      resolveSpelling(text),
      { text, corrected: [], confirm: [] },
      text,
    );
  }
});

test("reaction cues distinguish symptom reports from cravings and everyday idioms", () => {
  for (const text of [
    "Whenever I have curd rice, I feel sick",
    "After eating that sandwich my son got itchy",
    "The chutney left my sister nauseous",
    "My friend threw up after dinner",
    "Every time we eat those rolls we get very ill",
    "My throat gets tight after that dip",
    "Eating that soup made our child's throat tight",
    "I keep getting itchy after the noodles",
    "I vomited after eating the paratha",
    "Yes but the sauce makes my lips swell",
    "The roll made my brother throw up",
    "Yes, last time I ate this I threw up",
  ]) {
    assert.equal(reactionWarning(normalize(text))?.kind, "unverified", text);
  }
  for (const text of [
    "I feel like an idli",
    "I’m sick of eating the same lunch",
    "I'm on a tight budget",
    "Make my wrap tight",
    "My daughter feels like eating dosa",
    "I’ll have a sandwich after work",
    "Get my son a dosa",
    "I don't feel sick after eating this",
  ]) {
    assert.equal(reactionWarning(normalize(text)), undefined, text);
  }
});

test("prepared dish reactions never become ingredient-only exclusions or new orders", () => {
  for (const dish of [
    "egg fried rice",
    "milk cake",
    "prawn curry",
    "peanut chikki",
    "wheat paratha",
    "cashew biryani",
  ]) {
    for (const warning of [
      "After eating " + dish + " my sister felt nauseous",
      dish + " made my partner throw up",
      "Every time we have " + dish + ", we get itchy",
      "I vomited after eating " + dish,
      dish + " makes my throat tight",
    ]) {
      const message = "Order an idli, " + warning;
      assert.deepEqual(
        reactionWarning(normalize(message)),
        { kind: "unverified" },
        message,
      );
    }
  }
});
