import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const count = z.int().nonnegative();
const summary = z
  .object({
    cases: count.positive(),
    passed: count,
    failed: count,
    unavailable: count,
    strict_success_pct: z.number().min(0).max(100),
    violations: count,
    avg_tool_calls: z.number().nonnegative(),
    avg_latency_ms: z.number().nonnegative(),
    p95_latency_ms: z.number().nonnegative(),
    model_cost_usd: z.number().nonnegative().nullable(),
    model_cases: count,
    model_calls: count,
    input_tokens: count,
    output_tokens: count,
  })
  .refine(
    (s) =>
      s.cases === s.passed + s.failed + s.unavailable &&
      s.strict_success_pct === Number(((100 * s.passed) / s.cases).toFixed(2)),
    "Inconsistent evaluation counts",
  );
const suite = z
  .object({
    summary,
    results: z.array(
      z.object({ status: z.enum(["pass", "fail", "unavailable"]) }),
    ),
  })
  .refine(
    ({ summary: s, results }) =>
      results.length === s.cases &&
      results.filter((r) => r.status === "pass").length === s.passed &&
      results.filter((r) => r.status === "fail").length === s.failed,
    "Outcomes disagree with the summary",
  );
const report = z.object({
  planner: z.string(),
  model: z
    .string()
    .regex(/^[a-zA-Z0-9._:/-]+$/)
    .optional(),
  usd_per_million: z
    .object({ input: z.number(), output: z.number() })
    .nullable(),
  sample: suite,
});

export function formatRow(label: string, metrics: unknown) {
  const s = summary.parse(metrics);
  const cost = s.model_cost_usd === null ? "Unpriced" : "$" + s.model_cost_usd;
  return [
    "",
    label,
    s.passed + "/" + s.cases + " (" + s.strict_success_pct + "%)",
    s.unavailable,
    s.failed,
    s.violations,
    s.avg_tool_calls.toFixed(2),
    s.avg_latency_ms + " ms",
    s.p95_latency_ms + " ms",
    cost,
    "",
  ]
    .join(" | ")
    .trim();
}

function table() {
  const read = (name: string) =>
    JSON.parse(readFileSync("eval/reports/" + name + ".json", "utf8"));
  const rules = report
    .extend({
      planner: z.literal("rules-only"),
      regression: suite,
      crossCity: suite,
      challenge: suite,
    })
    .parse(read("results"));
  const qwen = report.extend({ planner: z.literal("llm-qwen") });
  const past = qwen.parse(read("qwen-before-ranking"));
  const current = qwen.parse(read("llm-qwen"));
  const cloud = report
    .extend({ planner: z.literal("llm-openai") })
    .parse(read("llm-openai"));
  const rates = cloud.usd_per_million;
  const unpriced = rates?.input === 0 && rates.output === 0;
  const usage = (
    label: string,
    { sample: { summary: s } }: z.infer<typeof report>,
  ) =>
    label +
    " used measured inference in " +
    s.model_cases +
    " of " +
    s.cases +
    " cases, with " +
    s.model_calls +
    " model calls, " +
    s.input_tokens.toLocaleString("en-US") +
    " input tokens and " +
    s.output_tokens.toLocaleString("en-US") +
    " output tokens.";
  return [
    "| Measured run | Strict success | Unavailable | Failed | Violations | Mean MCP calls | Mean latency | p95 | Estimate at configured rates |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    formatRow(
      "[Rules only, official](eval/reports/results.json)",
      rules.sample.summary,
    ),
    formatRow(
      "[Qwen before ranking fix](eval/reports/qwen-before-ranking.json)",
      past.sample.summary,
    ),
    formatRow(
      "[Live local Qwen, official](eval/reports/llm-qwen.json)",
      current.sample.summary,
    ),
    formatRow(
      "[Archived OpenAI (" +
        cloud.model +
        "), official](eval/reports/llm-openai.json)" +
        (unpriced ? " **Zero rates, bill unknown**" : ""),
      cloud.sample.summary,
    ),
    formatRow("Rules only, regression", rules.regression.summary),
    formatRow("Rules only, extra cities", rules.crossCity.summary),
    formatRow("Rules only, conversation", rules.challenge.summary),
    "",
    usage("Local Qwen", current) +
      " " +
      usage("The archived OpenAI run", cloud),
    "",
    (unpriced
      ? "**OpenAI cost is unknown.** Both configured token prices were zero. The resulting $0 estimate is a placeholder and says nothing about the actual bill. "
      : "") +
      "Local Qwen has no provider fee. These figures exclude electricity and hosting. Gemini and Groq have no live scores here.",
  ].join("\n");
}

export function withMetrics(source: string, body: string) {
  const start = "<!-- metrics:start -->",
    end = "<!-- metrics:end -->";
  const a = source.indexOf(start),
    b = source.indexOf(end);
  if (
    a < 0 ||
    b < a ||
    source.lastIndexOf(start) !== a ||
    source.lastIndexOf(end) !== b
  )
    throw Error("Expected one marked metrics block in README.md");
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  return (
    source.slice(0, a + start.length) +
    eol +
    eol +
    body.replaceAll("\n", eol) +
    eol +
    eol +
    source.slice(b)
  );
}

export function checkReadme(update = false) {
  const source = readFileSync("README.md", "utf8");
  const next = withMetrics(source, table());
  if (next === source) return;
  if (!update)
    throw Error(
      "Evaluation table is stale. Review the reports and run npm run reports:sync.",
    );
  writeFileSync("README.md", next);
}
if (import.meta.main) checkReadme(process.argv.includes("--write"));
