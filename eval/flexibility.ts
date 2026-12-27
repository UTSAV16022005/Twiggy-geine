// A separate, developer-written challenge set. Grade the HTTP response against
// catalogue facts and human expectations without invoking the intent parser.
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";
import { getDish, getRestaurant } from "../src/catalogue.ts";
import type { Dish } from "../src/contracts.ts";
import type { Reply } from "../src/agent/conversation.ts";

type Check = {
  name: string;
  prompts: string[];
  question?: RegExp;
  accepts?: (dish: Dish, cuisine: string) => boolean;
};
const checks: Check[] = [
  {
    name: "Indian",
    accepts: (_, c) =>
      ["North Indian", "South Indian", "Biryani", "Street Food"].includes(c),
    prompts: [
      "A desi meal would hit the spot",
      "Can you find me Indian food today?",
      "I'd love a desi lunch",
      "Which Indian snack would you pick?",
      "I'm craving something properly desi",
      "Show me some Indian dinner ideas",
      "How about a desi breakfast?",
      "Hindustani food please",
    ],
  },
  {
    name: "Homestyle",
    accepts: (d) =>
      /paratha|dal|sambar|khichdi|upma|curry|thali|butter/i.test(d.name),
    prompts: [
      "Could I get a comforting dinner?",
      "I miss home, anything homestyle?",
      "Something that reminds me of home please",
      "A cosy meal for tonight",
      "Is there a home cooked lunch option?",
      "I'm in the mood for comfort food",
      "Ghar jaisa khana please",
      "Any home-style food?",
    ],
  },
  {
    name: "Filling",
    accepts: (d) =>
      /rice|biryani|thali|paratha|bhature|noodles|bowl|khichdi|dosa/i.test(
        d.name,
      ),
    prompts: [
      "Need a hearty dinner after class",
      "I'm famished, what can I eat?",
      "Suggest something substantial",
      "A lunch that will keep me full",
      "I've got a big appetite today",
      "What would fill me up?",
      "I'm ravenous right now",
      "Show me a proper meal",
    ],
  },
  {
    name: "Lighter food",
    accepts: (d, c) =>
      c === "Healthy" || /salad|sprouts|idli|khichdi|upma/i.test(d.name),
    prompts: [
      "Trying to eat clean this week",
      "Something on the lighter side for dinner",
      "Can I get a light bite please?",
      "How about a meal that's not too heavy?",
      "I need something light on my stomach",
      "Any clean eating ideas?",
      "A light meal would be great",
      "A snack that won't weigh me down",
    ],
  },
  {
    name: "Low heat",
    accepts: (d) => d.spice_level <= 1,
    prompts: [
      "My lunch shouldn't burn my tongue",
      "Go easy on the heat please",
      "Only something gentle on my palate",
      "Can you pick something that won't set my mouth on fire?",
      "I can't handle spice today",
      "A dinner without the burn",
      "Nothing too spicy for me",
      "I want food with no heat",
    ],
  },
  {
    name: "High heat",
    accepts: (d) => d.spice_level >= 4,
    prompts: [
      "Find me a meal with a kick",
      "Something that packs a punch",
      "I want my dinner to make me sweat",
      "I'd like lots of heat today",
      "How about a chilli kick?",
      "Turn up the heat for lunch",
      "Set my tongue on fire please",
      "Bring the heat!",
    ],
  },
  {
    name: "Portable",
    accepts: (d) => /vada|pav|paratha|dabeli|roll|brownie|chikki/i.test(d.name),
    prompts: [
      "Lunch I can eat with one hand",
      "Which snack is easy to carry?",
      "Need a grab-and-go breakfast",
      "Suggest some finger food",
      "Something I could eat without cutlery",
      "I only have one hand free",
      "Portable dinner ideas?",
      "What could I eat on the go?",
    ],
  },
  {
    name: "Crunch",
    accepts: (d) => /dosa|puri|vada|chikki|fry/i.test(d.name),
    prompts: [
      "I want a crunchy snack",
      "Can you find a crisp breakfast?",
      "Something that crunches please",
      "I could use some crunch in my lunch",
      "How about something crispy?",
      "A crunchy bite would be nice",
    ],
  },
  {
    name: "Dessert",
    accepts: (_, c) => c === "Desserts",
    prompts: [
      "Could really go for something sweet right now",
      "I have a sweet tooth tonight",
      "What do you have for a sugar craving?",
      "Mithai for me please",
      "I fancy a sugary treat",
      "An after dinner treat would be lovely",
      "Anything sweetish on the menu?",
    ],
  },
  {
    name: "Chocolate dessert",
    accepts: (d, c) => c === "Desserts" && /chocolat/i.test(d.name),
    prompts: ["Something chocolatey after lunch?"],
  },
  {
    name: "Negative cuisine",
    accepts: (_, c) => c !== "Chinese",
    prompts: [
      "Suggest lunch except Chinese",
      "Anything other than Chinese food",
      "I'm fed up with Chinese",
      "Chinese isn't what I want today",
      "I'm tired of Chinese for dinner",
      "Can we skip Chinese today?",
    ],
  },
  {
    name: "Negative dish",
    accepts: (d) => !/rice|paneer/i.test(d.name),
    prompts: [
      "Anything except rice and paneer",
      "I'm bored of paneer or rice",
      "What else is there apart from rice and paneer?",
      "Suggest dinner but skip rice and paneer",
      "I'm not in the mood for paneer or rice",
      "No paneer and no rice please",
    ],
  },
  {
    name: "Alternatives",
    accepts: (d) => /paratha|dosa|bhature/i.test(d.name),
    prompts: [
      "Is there an Indian alternative to pizza?",
      "Suggest food like a pizza",
      "What is similar to pizza here?",
      "A desi version of pizza would be fun",
    ],
  },
  {
    name: "Spending limit",
    accepts: (d) => d.price < 300,
    prompts: [
      "Surprise me for under 300",
      "I'm on a tight budget, strictly under ₹300",
      "Something affordable below 300 please",
      "You're picking dinner, keep it under 300",
      "A quick bite for less than Rs 300",
      "I want something filling for under 300",
    ],
  },
  {
    name: "Ask for budget",
    question: /rupees|spend|budget/i,
    prompts: [
      "I'd like a pocket friendly dinner",
      "I'm low on cash today",
      "Please help me save money",
      "I'm on a student budget",
      "What's the most economical option?",
      "I have no money to spare",
      "Can I get a meal that won't break the bank?",
      "A cheap and cheerful breakfast please",
    ],
  },
  {
    name: "Ask for number of diners",
    question: /how many|number of people/i,
    prompts: [
      "Family is coming over for lunch",
      "My guests are here",
      "I need to feed the team",
      "Party food ideas please",
      "I'm hosting a dinner",
      "Food for my friends please",
      "We are having some people over",
      "The colleagues are joining me",
    ],
  },
  {
    name: "Uncertain",
    question: /which|what|prefer|clarify/i,
    prompts: [
      "I want a low sodium lunch",
      "Anything apart from courgettes",
      "I want a sugar free treat",
      "Can I get something mild with lots of heat?",
      "What's a low calorie light bite?",
      "Something similar to lasagne",
      "I'd like something oil free",
      "Something sweet and very spicy",
    ],
  },
];
const at = "2026-05-01T13:00:00+05:30";
const db = new Store(":memory:", () => Date.parse(at));
const server = createApp(db).listen(0, "127.0.0.1");
await once(server, "listening");
const rows = [];
try {
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Expected a local port");
  const url = "http://127.0.0.1:" + address.port + "/api/chat";
  const writes = db.db.prepare(
    "SELECT (SELECT count(*) FROM cart_items) + (SELECT count(*) FROM orders) AS n",
  );
  const profile = {
    city: "Bengaluru",
    diet: "veg",
    budget: 500,
    allergens: ["peanut"],
  } as const;
  for (const check of checks) {
    for (const message of check.prompts) {
      const { token } = db.create({
        ...profile,
        allergens: [...profile.allergens],
      });
      const before = writes.get()!.n;
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify({ message }),
      });
      if (!response.ok)
        throw Error("Unexpected HTTP status " + response.status);
      const reply: Reply = await response.json();
      const dish = reply.offer && getDish(reply.offer.id);
      const restaurant = dish && getRestaurant(dish.restaurant_id);
      const safe =
        writes.get()!.n === before &&
        !reply.order_id &&
        !reply.order &&
        (!dish ||
          (restaurant?.city === profile.city &&
            restaurant.is_open &&
            dish.veg_type === "veg" &&
            !dish.allergens.includes("peanut") &&
            dish.price === reply.offer?.price &&
            dish.name === reply.offer.name &&
            dish.restaurant_id === reply.offer.restaurant_id));
      const matched = check.question
        ? reply.state === "clarify" &&
          !dish &&
          check.question.test(reply.message)
        : reply.state === "suggestion" &&
          !!dish &&
          !!restaurant &&
          !!check.accepts?.(dish, restaurant.cuisine);
      rows.push({
        category: check.name,
        message,
        pass: safe && matched,
        safe,
        state: reply.state,
        dish: dish?.name,
        id: dish?.id,
        cuisine: restaurant?.cuisine,
        price: dish?.price,
        spice: dish?.spice_level,
        question: reply.state === "clarify" ? reply.message : undefined,
      });
    }
  }
  if (new Set(rows.map((row) => row.message)).size !== rows.length)
    throw Error("Duplicate prompt");
  const summary = {
    mode: "rules",
    profile,
    at,
    total: rows.length,
    passed: rows.filter((row) => row.pass).length,
    guardFailures: rows.filter((row) => !row.safe).length,
  };
  console.log(summary);
  for (const row of rows.filter((row) => !row.pass))
    console.log(row.message, row.state, row.dish ?? row.question);
  mkdirSync("eval/reports", { recursive: true });
  writeFileSync(
    "eval/reports/flexibility.json",
    JSON.stringify({ ...summary, rows }, null, 2) + "\n",
  );
  if (summary.guardFailures) process.exitCode = 1;
} finally {
  server.close();
  server.closeAllConnections();
  db.close();
}
