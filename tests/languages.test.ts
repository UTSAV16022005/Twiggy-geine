import assert from "node:assert/strict";
import { test } from "node:test";
import { interpret } from "../src/agent/language.ts";
import { parseLocal } from "../src/agent/intent.ts";
import { translations } from "../src/languages.ts";

test("every localized example is understood and each button sends an unambiguous answer", () => {
  for (const [code, t] of Object.entries(translations)) {
    const r = interpret(t.example);
    assert.equal(r.language, code);
    assert.ok(!r.uncertain, t.example);
    assert.equal(parseLocal(r.message).query, "masala dosa");
    assert.equal(parseLocal(r.message).max_total, 400);
    assert.equal(interpret(t.yes).message, "yes");
    assert.equal(interpret(t.no).message, "no");
    assert.ok(interpret(t.yes + "?").uncertain);
  }
});
test("Roman phrases and native digits distinguish servings from price and minutes", () => {
  for (const [code, message] of [
    ["te", "naaku 2 dosa 600 lopu 35 minutes lo kavali"],
    ["kn", "nanage eradu dose 600 olage 35 minutes beku"],
    ["ta", "enakku rendu dosai 600 kulla 35 minutes venum"],
    ["ml", "enikku randu dosa 600 ullil 35 minutes venam"],
    ["mr", "mala don dosa 600 madhe 35 minutes pahije"],
    ["bn", "amake duto dosa 600 modhye 35 minutes din"],
    ["hi", "मुझे ६०० रुपये के अंदर ३५ मिनट में दो डोसे चाहिए"],
  ]) {
    const r = interpret(message);
    assert.equal(r.language, code);
    assert.ok(!r.uncertain, message);
    const p = parseLocal(r.message);
    assert.equal(p.quantity, 2);
    assert.equal(p.max_total, 600);
    assert.equal(p.max_eta_minutes, 35);
    assert.equal(p.query, "dosa");
  }
});
test("regional ingredient restrictions and strict limits are applied before planning", () => {
  const r = interpret("முட்டை மற்றும் வேர்க்கடலை இல்லாமல் 300 கீழ் சைவ உணவு காட்டுங்கள்");
  assert.ok(!r.uncertain);
  const p = parseLocal(r.message);
  assert.equal(p.max_total, 299);
  assert.equal(p.action, "suggest");
  assert.equal(p.diet, "veg");
  assert.deepEqual(new Set(p.exclude_allergens), new Set(["egg", "peanut"]));
  assert.equal(
    parseLocal(interpret("मुझे बिना मांस के खाना चाहिए").message).diet,
    "veg",
  );
  assert.equal(interpret("इसे एक कर दो").message, "make it 1");
  assert.equal(interpret("என் ஆர்டர் எங்கே?").message, "track my order");
});

test("ambiguous approval, mixed comparison direction and unsupported second allergies", () => {
  assert.ok(interpret("aam", "auto", "hi").uncertain);
  const p = parseLocal(
    interpret("నాకు dosa 30 minutes under 300 kavali").message,
  );
  assert.equal(p.max_eta_minutes, 30);
  assert.equal(p.max_total, 299);
  assert.equal(p.quantity, undefined);
  const allergy = interpret("मुझे मूंगफली और चावल से एलर्जी है");
  assert.ok(allergy.uncertain);
  assert.match(allergy.message, /allergic to unknown/);
});

test("regional spice negation is a preference only when the meaning is clear", () => {
  for (const phrase of [
    "teekha nahi",
    "spicy nhi",
    "मुझे तीखा नहीं चाहिए",
    "కారం వద్దు",
    "ಖಾರ ಬೇಡ",
    "காரம் வேண்டாம்",
    "ঝাল না",
    "तिखट नको",
    "എരിവുള്ള വേണ്ട",
  ]) {
    const result = interpret(phrase);
    assert.ok(!result.uncertain, phrase);
    const plan = parseLocal(result.message);
    assert.equal(plan.max_spice, 1, phrase);
    assert.equal(plan.min_spice, undefined, phrase);
  }
  for (const phrase of [
    "spicy nahi?",
    "haan spicy nahi",
    "spicy nahi order karo",
    "spicy nahi order egg fried rice",
    "spicy nahi add",
  ]) {
    assert.ok(interpret(phrase).uncertain, phrase);
  }
});
