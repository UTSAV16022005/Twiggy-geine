type Rates = { input: number; output: number };
export function pricing(
  provider: string,
  env: NodeJS.ProcessEnv,
): Rates | null {
  if (provider === "qwen" || provider === "rules")
    return { input: 0, output: 0 };
  const rate = (value?: string) => (value?.trim() ? Number(value) : NaN);
  const input = rate(env.LLM_INPUT_USD_PER_MILLION);
  const output = rate(env.LLM_OUTPUT_USD_PER_MILLION);
  if (![input, output].every((n) => Number.isFinite(n) && n >= 0)) return null;
  return { input, output };
}
export function charges(
  tokens: { input_tokens: number; output_tokens: number; incomplete: boolean },
  rates: Rates | null,
) {
  if (!rates || tokens.incomplete) return null;
  return (
    (tokens.input_tokens * rates.input + tokens.output_tokens * rates.output) /
    1_000_000
  );
}
