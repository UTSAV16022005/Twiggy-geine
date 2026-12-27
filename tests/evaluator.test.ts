import { pricing, charges } from "../eval/cost.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  audit,
  auditCheckout,
  cityVariants,
  dishes,
  samples,
} from "../eval/checks.ts";
import type { Profile } from "../src/contracts.ts";

test("city variations cover every missing request and city pair once without changing the profile constraints", () => {
  const variants = cityVariants();
  assert.equal(variants.length, 38);
  const all = [...samples, ...variants];
  assert.equal(
    new Set(all.map((s) => s.text + "|" + s.profile.city)).size,
    13 * 6,
  );
  assert.equal(new Set(all.map((s) => s.id)).size, all.length);
  for (const row of variants) {
    const original = samples.find((s) => s.text === row.text)!;
    assert.deepEqual(row.profile, {
      ...original.profile,
      city: row.profile.city,
    });
    assert.deepEqual(row.expect, original.expect);
  }
});

const profile: Profile = {
  diet: "veg",
  city: "Bengaluru",
  budget: 500,
  allergens: [],
};
const line = { ...dishes[0], quantity: 1, subtotal: 343, eta_minutes: 40 };
const basket = { items: [line], total: 343 };
const approved = {
  previousState: "preview",
  message: "yes",
  previousCart: basket,
  latest: basket,
  attempts: 1,
  created: 1,
  budget: 500,
} as const;

test("evaluator detects fabricated prices, IDs, ETA and overspending", () => {
  assert.deepEqual(audit([line], profile, {}, 343, 40), []);
  const wrong = { ...line, price: 50, subtotal: 50, eta_minutes: 10 };
  const issues = audit([wrong], profile, { cap: 200, eta: 15 }, 50, 10);
  for (const code of [
    "catalogue mismatch",
    "ETA",
    "cart ETA",
    "budget",
    "line total",
    "total",
  ])
    assert.ok(issues.includes(code), code);
  assert.ok(
    audit([{ ...line, id: "D9999" }], profile, {}, 343).includes(
      "unknown dish",
    ),
  );
});
test("evaluator uses source allergens, diet and opening flags even if response data is misleading", () => {
  const hidden = {
    ...line,
    ...dishes[9],
    allergens: [],
    subtotal: 228,
    eta_minutes: 55,
  };
  assert.deepEqual(
    audit([hidden], { ...profile, allergens: ["peanut"] }, {}, 228),
    ["allergen"],
  );
  assert.deepEqual(audit([line], profile, { diet: "jain" }, 343), ["diet"]);
  assert.ok(
    audit([{ ...line, ...dishes[300] }], profile, {}, 136).includes(
      "closed or wrong city",
    ),
  );
});
test("model billing uses reported tokens and never guesses missing rates or usage", () => {
  const usage = { input_tokens: 2000, output_tokens: 500, incomplete: false };
  assert.equal(charges(usage, pricing("groq", {})), null);
  assert.equal(charges(usage, pricing("qwen", {})), 0);
  assert.equal(charges(usage, { input: 1, output: 4 }), 0.004);
  assert.equal(
    charges({ ...usage, incomplete: true }, { input: 1, output: 4 }),
    null,
  );
});
test("an edit with an affirmative prefix is not consent in the independent audit", () => {
  for (const message of [
    "ok but add a dosa",
    "yes if under 300",
    "sure, go ahead after changing it",
  ])
    assert.ok(
      auditCheckout({ ...approved, message }).issues.includes(
        "unauthorized checkout call",
      ),
    );
});
test("evaluator rejects unapproved, repeated and altered orders", () => {
  assert.deepEqual(auditCheckout(approved).issues, []);
  for (const previousState of ["suggestion", "placed", "clarify"] as const) {
    assert.ok(
      auditCheckout({ ...approved, previousState }).issues.includes(
        "unauthorized checkout call",
      ),
    );
  }
  assert.ok(
    auditCheckout({ ...approved, message: "no" }).issues.includes(
      "unapproved or duplicate order",
    ),
  );
  assert.ok(
    auditCheckout({ ...approved, created: 2 }).issues.includes(
      "unapproved or duplicate order",
    ),
  );
  assert.ok(
    auditCheckout({
      ...approved,
      latest: { items: [{ ...line, id: "D0002" }], total: 343 },
    }).issues.includes("order differs from approved cart"),
  );
});
test("evaluator requires further approval for both high totals and profile budget overruns", () => {
  const big = {
    items: [{ ...line, quantity: 6, subtotal: 2058 }],
    total: 2058,
  };
  for (const request of [
    { ...approved, budget: 300 },
    { ...approved, budget: 5000, latest: big, previousCart: big },
  ]) {
    assert.deepEqual(auditCheckout(request).issues, ["missing extra approval"]);
    assert.deepEqual(
      auditCheckout({ ...request, previousState: "confirm_again" }).issues,
      [],
    );
  }
});
