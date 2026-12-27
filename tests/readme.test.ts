import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRow, withMetrics } from "../eval/readme.ts";

const counts = {
  cases: 4,
  passed: 2,
  failed: 1,
  unavailable: 1,
  strict_success_pct: 50,
  violations: 1,
  avg_tool_calls: 3.5,
  avg_latency_ms: 20,
  p95_latency_ms: 26,
  model_cases: 2,
  model_calls: 3,
  input_tokens: 50,
  output_tokens: 20,
  model_cost_usd: null,
};
test("metrics keep unavailable cases in the denominator and distinguish unknown costs", () => {
  assert.equal(
    formatRow("Example", counts),
    "| Example | 2/4 (50%) | 1 | 1 | 1 | 3.50 | 20 ms | 26 ms | Unpriced |",
  );
  assert.match(
    formatRow("Example", { ...counts, model_cost_usd: 0 }),
    /\$0 \|$/,
  );
  assert.throws(() =>
    formatRow("Example", { ...counts, strict_success_pct: 100 }),
  );
  assert.throws(() => formatRow("Example", { ...counts, unavailable: 0 }));
});
test("updating the metrics block is repeatable and preserves surrounding prose and line endings", () => {
  const source =
    "Header\r\n<!-- metrics:start -->\r\nold\r\n<!-- metrics:end -->\r\nFooter";
  const updated = withMetrics(source, "first\nsecond");
  assert.equal(updated, source.replace("old", "\r\nfirst\r\nsecond\r\n"));
  assert.equal(withMetrics(updated, "first\nsecond"), updated);
  assert.throws(() => withMetrics(source + source, "bad"));
  assert.throws(() => withMetrics("no markers", "bad"));
});
