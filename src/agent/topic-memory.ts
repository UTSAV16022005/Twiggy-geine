import { readFileSync } from "node:fs";
import type { Plan } from "./intent.ts";

// Compact CPU inference. PyTorch stores gates in input, forget, cell,
// output order. Only synthetic event categories enter the network.
export type Topic = "desserts" | "rice" | NonNullable<Plan["meal"]>;
export type TopicEvent = Topic | "none" | "filter" | "question" | "resume";
type Weights = {
  events: TopicEvent[];
  topics: (Topic | "none")[];
  size: number;
  input: number[][];
  hidden: number[][];
  bias: number[];
  readout: number[][];
  offset: number[];
};
const weights: Weights = JSON.parse(
  readFileSync(new URL("./memory-weights.json", import.meta.url), "utf8"),
);
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const dot = (a: number[], b: number[]) =>
  a.reduce((n, x, i) => n + x * b[i], 0);

export function recallTopic(events: TopicEvent[]): Topic | undefined {
  if (!events.length) return;
  const w = weights;
  const h = Array<number>(w.size).fill(0),
    cell = h.slice();
  for (const event of events.slice(-6)) {
    const index = w.events.indexOf(event);
    if (index < 0) return;
    const gate = w.bias.map(
      (b, k) => b + w.input[k][index] + dot(w.hidden[k], h),
    );
    for (let j = 0; j < w.size; j++) {
      cell[j] =
        sigmoid(gate[w.size + j]) * cell[j] +
        sigmoid(gate[j]) * Math.tanh(gate[2 * w.size + j]);
      h[j] = sigmoid(gate[3 * w.size + j]) * Math.tanh(cell[j]);
    }
  }
  const scores = w.readout.map((row, i) => dot(row, h) + w.offset[i]);
  const best = Math.max(...scores);
  const confidence = 1 / scores.reduce((sum, x) => sum + Math.exp(x - best), 0);
  const topic = w.topics[scores.indexOf(best)];
  // Never invent a topic or bring one back across a reset.
  if (
    topic !== "none" &&
    confidence >= 0.85 &&
    events.lastIndexOf(topic) > events.lastIndexOf("none")
  )
    return topic;
}

export function topicOf(plan: Plan): Topic | undefined {
  if (plan.cuisine === "desserts") return "desserts";
  if (plan.query === "rice") return "rice";
  return plan.meal;
}

export const resumeTopic =
  /^(?:what (?:else )?(?:fits|works)(?: (?:now|for me|these limits))?|what (?:else )?can i (?:have|eat)(?: now)?|(?:any|show me|suggest) (?:other |matching |suitable )?options(?: for me| now)?|try again with (?:those|my|these) (?:limits|preferences|filters))\??$/;

export function topicPlan(topic: Topic): Plan {
  if (topic === "desserts") return { action: "suggest", cuisine: topic };
  if (topic === "rice") return { action: "suggest", query: topic };
  return { action: "suggest", meal: topic };
}
