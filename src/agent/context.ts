import type { RecommendationRequest } from "../contracts.ts";

export type PickContext = {
  preferences?: RecommendationRequest["preferences"];
  comparison?: string;
  forGroup?: boolean;
  weather?: RecommendationRequest["weather"];
  useHistory: boolean;
  pairing: boolean;
  skipped: string[];
  maxPrice?: number;
};
const hotDay =
  /\b(?:hot (?:day|weather|outside|afternoon|summer)|(?:weather|day) is hot|it['’]s hot(?: today)?\b|heatwave|summer heat)\b/;
export function pickContext(text: string): PickContext | undefined {
  // Weather describes a preference. A request for hot food still means spice.
  const weather = /\b(?:rain|rainy|raining|monsoon|drizzle)\b/.test(text)
    ? "rainy"
    : hotDay.test(text)
      ? "hot"
      : /\b(?:(?:cold|cool|chilly) (?:outside|day|weather|evening|night)|winter|freezing outside)\b/.test(
            text,
          )
        ? "cool"
        : undefined;
  const pairing =
    /\b(?:pair|go(?:es)? (?:well )?with|complement|alongside)\b.*\b(?:cart|order|this|that)\b/.test(
      text,
    );
  const useHistory =
    /\b(?:based on|using|use|from|like|consider)\s+(?:my )?(?:(?:previous|past|recent) orders|order history|history|what i (?:usually )?(?:order|ordered|like))\b/.test(
      text,
    ) &&
    !/\b(?:not|no|without|skip|never|avoid|ignore|don't)\b.{0,35}\b(?:orders|history)\b/.test(
      text,
    );
  const now =
    /\b(?:right now|this time of day|what (?:should|can) i eat(?: now)?|suggestions? for now|what do you recommend now)\b/.test(
      text,
    );
  const asks =
    /\b(?:suggest|suggestions?|recommend|recommendations?|ideas?|what|which|show|find|options|craving)\b/.test(
      text,
    );
  if (!(pairing || (asks && (now || weather || useHistory)))) return;
  return { weather, useHistory, pairing, skipped: [] };
}

export function contextTerms(text: string) {
  return text
    .replace(hotDay, " ")
    .replace(
      /\bfrom (?:my )?(?:(?:previous|past|recent) orders|order history|history)\b/g,
      " ",
    );
}
