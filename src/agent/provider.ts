import { cloudAgent } from "./cloud.ts";
import type { Planner } from "./intent.ts";

export async function configurePlanner(
  env: NodeJS.ProcessEnv,
): Promise<Planner | undefined> {
  const provider =
    env.LLM_PROVIDER?.trim() ||
    env.LOCAL_MODEL?.trim() ||
    (env.GEMINI_API_KEY || env.GEMINI_MODEL
      ? "gemini"
      : env.GROQ_API_KEY || env.GROQ_MODEL
        ? "groq"
        : env.OPENAI_API_KEY || env.OPENAI_MODEL
          ? "openai"
          : "rules");
  if (provider === "rules") return undefined;
  if (provider === "qwen") {
    const entry = new URL("../../local-model/index.mjs", import.meta.url);
    return (await import(entry.href)).createAgent();
  }
  if (provider !== "gemini" && provider !== "groq" && provider !== "openai")
    throw new Error("Unsupported LLM_PROVIDER");
  const prefix = provider.toUpperCase();
  const key = env[prefix + "_API_KEY"]?.trim(),
    model = env[prefix + "_MODEL"]?.trim();
  if (!key || !model || !/^[a-zA-Z0-9._:/-]{1,120}$/.test(model))
    throw new Error("Set " + prefix + "_API_KEY and " + prefix + "_MODEL.");
  return cloudAgent(provider, key, model);
}
