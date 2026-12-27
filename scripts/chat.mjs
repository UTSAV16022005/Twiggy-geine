import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const base = "http://127.0.0.1:" + (process.env.PORT ?? 3000);
const ask = async (path, data, token) => {
  const response = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(data),
  });
  if (!response.ok)
    throw new Error(
      "Request failed: " + response.status + " " + (await response.text()),
    );
  return response.json();
};
const { token } = await ask("/api/eval/token", {
  diet: "veg",
  allergens: ["peanut"],
  city: "Bengaluru",
  budget: 500,
});
const terminal = createInterface({ input: stdin, output: stdout });
console.log(
  "Twiggy Genie · Bengaluru · vegetarian · peanut excluded · ₹500 budget",
);
console.log(
  'Try "Order a dosa" or "Suggest a spicy lunch under ₹300". Type /exit to quit.',
);
let reply_to;
try {
  while (true) {
    const message = (await terminal.question("You > ")).trim();
    if (message === "/exit") break;
    if (!message) continue;
    const result = await ask("/api/chat", { message, reply_to }, token);
    reply_to = result.turn_id;
    console.log("Genie > " + result.message);
    console.log(
      "  " +
        [
          result.usage.model,
          ...result.trace.map((t) => t.name + " " + t.ms + "ms"),
        ].join(" · "),
    );
  }
} finally {
  terminal.close();
}
