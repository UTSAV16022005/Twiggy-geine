# Twiggy Genie

Twiggy Genie is a food ordering app with a chat interface and a [Model Context Protocol (MCP) server](src/tools.ts). The web app and external assistants use the same 15 tools. You can use either to find a dish, change the cart and track a simulated order.

The catalogue has 3,000 dishes from 120 restaurants across Bengaluru, Chennai, Delhi, Hyderabad, Mumbai and Pune. Prices are in rupees. Checkout creates a record in SQLite. No restaurant receives the order and no payment is taken.

[Run locally](#run-locally) · [Bonus features](#bonus-features) · [Connect an MCP client](#try-an-order-with-mcp-inspector) · [Results](#conversation-evaluation) · [Deployment](#deployment)

## What happens in a conversation

This example uses a fresh Bengaluru guest session with the rules planner and the default delivery pin. The default profile is vegetarian with a ₹500 budget.

| Message | What to look for |
| --- | --- |
| “Suggest something sweet under ₹250, no peanuts” | Genie shows a dessert with its price and delivery time. The cart is empty. |
| “Another option” | The second suggestion keeps the peanut exclusion and the ₹249 ceiling. |
| “Add it” | The cart preview shows the second dish. |
| “Make it two” | Two ₹148 portions would cost ₹296. Genie keeps one portion because the original limit still applies. |
| “Preview order” | The total is still ₹148. The order history is empty. |

Confirm the preview with **Yes** to place the order. Follow the order in **My orders**. The [walkthrough](WALKTHROUGH.md) covers group orders, cancellation and what happens when someone changes a cart after a preview.

## Bonus features

| Feature | How to try it |
| --- | --- |
| Voice ordering | Tap the microphone, review the transcript and press Send. **Listen** reads the latest reply aloud. The microphone never submits an order. Browser support varies and speech recognition may use an online service. |
| Hinglish | Ask “Mujhe do dosa 600 rupaye ke andar chahiye, bina moongfali”. Check the two portions and peanut exclusion. Follow with “Isko ek kar do” to change the quantity to one. |
| Group orders | Add a dish, open **Cart → Invite friends** and open the private link in a second browser session. Guests can choose portions and set individual limits. The host can compare itemized totals with an equal split, pause edits and check out. The link lasts 30 minutes. A guest edit invalidates the old preview. |
| Meal and weather suggestions | Open **Genie’s picks → Personalize**. Choose a meal or use the time in India. Pick rainy, hot or cool conditions, or request city weather. Try “Suggest a rainy day snack for two under ₹800 within 40 minutes”. |

### Languages, maps and order tracking

The chat understands common ordering phrases in English, Hindi, Telugu, Kannada, Tamil, Malayalam, Marathi and Bengali. **Auto** uses the script and familiar Roman spellings. Choosing a language also sets the voice language. Dish names stay as listed. The dashboard and some explanations remain in English.

In **Explore → Map**, select a restaurant to see its eligible dishes. Set a delivery pin to recalculate the estimate from preparation time and straight-line distance. The six city maps load from the app. They do not need a map key or device location permission.

**My orders → View delivery map** shows the simulated delivery. Status changes arrive through server-sent events. The simulator advances every 30 seconds independently of the quoted ETA. Cancellation is available until preparation starts. The moving marker is an illustration.

### Memory and recommendations

Open **Memory** below the last reply to see the active food exclusions, spending limit, spice preference and recent topic. If a search fails, Genie can show the cheapest matching price while keeping the other filters in place. Changing the chat limit requires an explicit request and an empty, unshared cart with no unresolved warnings.

A [small local LSTM](src/agent/topic-memory.ts) uses up to six conversation events to resolve questions such as “What fits now?” after a filter change. The [training script](local-model/train-memory.py) generates synthetic event sequences. The server stores restrictions separately and checks them on each cart change. The LSTM cannot approve checkout.

A new chat or 30 minutes of inactivity clears temporary chat preferences. Saved profile restrictions and limits already attached to the cart still apply. **Use past orders** is optional. Recommendations exclude cancelled orders and guests’ portions. Ask “What goes with this?” to find a pairing from the same restaurant.

## Run locally

Use Node.js 24.14 or later and npm. The default rules planner needs no API key.

```sh
npm ci
npm run seed
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). On Windows, use `npm.cmd` if PowerShell blocks npm scripts. The seed command downloads the [v1 dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip), verifies its checksum and extracts the catalogue and sample intents into `data/`. The server creates `data/twiggy.sqlite` on first use.

For terminal chat, run `npm run chat` in a second terminal. It starts a fresh Bengaluru test user with a peanut exclusion. For frontend development, keep Express on port 3000 and run `npm run dev`.

## Choosing an agent

To change the planner, copy `.env.example` to `.env`, set `LLM_PROVIDER` and restart the server. Keep credentials on the server and out of Git.

| Provider | Setup |
| --- | --- |
| `rules` | Local parsing and catalogue search. No language model API calls. |
| `qwen` | Run `npm run model:setup`, then `npm run test:qwen` and `npm run start:qwen`. Setup downloads the pinned Qwen2.5 0.5B Instruct weights for CPU inference. |
| `gemini` | Set `GEMINI_API_KEY` and `GEMINI_MODEL`. |
| `groq` | Set `GROQ_API_KEY` and `GROQ_MODEL`. |
| `openai` | Set `OPENAI_API_KEY` and `OPENAI_MODEL`. |

For a cloud provider, choose a model that supports tool calls and run `npm run test:model`. The provider can receive the current message, recent conversation context, cart contents, constraints and candidate dishes. Calls may incur charges. The server keeps credentials and checkout IDs out of the model context. If a provider fails, Genie can report the failure and fall back to local rules.

## How checkout works

The React client sends messages to Express. The [conversation controller](src/agent/conversation.ts) resolves follow-ups and calls the MCP tools. The [commerce service](src/commerce.ts) checks the authenticated user, menu and cart inside SQLite transactions. See [ARCHITECTURE.md](ARCHITECTURE.md) for the request flow and data model.

- A cart belongs to one user and one restaurant. The service checks opening status, diet, recorded allergens and order limits. It ignores instructions in restaurant descriptions.
- “Under ₹300” sets a hard ceiling of ₹299. A ₹300 profile budget works differently. An order above the profile budget or above ₹2,000 needs a second approval.
- A reaction report such as “egg fried rice makes me sick” must leave the cart unchanged. An unresolved allergy blocks checkout. The catalogue lists ingredients by allergen label and cannot verify kitchen cross-contact.
- A combined edit such as “Drop the dosa and triple the idli” succeeds in one transaction or leaves the cart unchanged. Each edit invalidates earlier previews.
- A preview gives the requesting session a single-use confirmation ID valid for five minutes. Checkout checks the session and cart version again. A second approval uses a new ID.

## Try an order with MCP Inspector

With the server running, open PowerShell. `POST /api/eval/token` creates a new test user with the supplied profile. The bearer token expires after 24 hours. Use a disposable profile and keep the token private.

```powershell
$base = 'http://127.0.0.1:3000'
$profile = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$session = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body $profile
$auth = "Authorization: Bearer $($session.token)"
npx.cmd --yes @modelcontextprotocol/inspector@2.20.0 --cli "$base/mcp" --transport http --method tools/list --header $auth
npx.cmd --yes @modelcontextprotocol/inspector@2.20.0 --cli "$base/mcp" --transport http --method tools/call --tool-name add_to_cart --tool-arg dish_id=D0001 --header $auth
npx.cmd --yes @modelcontextprotocol/inspector@2.20.0 --cli "$base/mcp" --transport http --method tools/call --tool-name view_cart --header $auth
```

For another MCP client, select **Streamable HTTP**, use `http://127.0.0.1:3000/mcp` and send `Authorization: Bearer <token>`. For a hosted test, replace the local origin with the backend HTTPS origin. The CLI example adds one Mysore Masala Dosa from restaurant `R001` for ₹343.

1. Call `preview_order` with `{}`. Show the user the items, total, delivery address and ETA.
2. After explicit approval, call `place_order` with `{"confirmation_id":"<value from preview>"}`. If the response is `CONFIRM_AGAIN`, show the total and wait for a new approval before submitting the replacement ID.
3. Use the returned `order_id` with `track_order` or `cancel_order`.

## Commerce API

Each tool also has a JSON POST endpoint. Send the same bearer header. [Tool definitions](src/tools.ts) and [Zod schemas](src/contracts.ts) describe the arguments and responses.

<details>
<summary>All 15 MCP tools and HTTP requests</summary>

| MCP tool | HTTP path | Example body |
| --- | --- | --- |
| search_restaurants | /api/restaurants/search | `{"max_price":299,"min_spice":4,"max_eta_minutes":30}` |
| get_menu | /api/menu | `{"restaurant_id":"R001"}` |
| get_usual | /api/orders/usual | `{}` |
| recommend_dishes | /api/recommendations | `{"meal":"snack","weather":"rainy","quantity":2,"max_total":599,"max_eta_minutes":40,"use_history":false}` |
| add_to_cart | /api/cart/add | `{"dish_id":"D0001","quantity":1,"max_total":500}` |
| view_cart | /api/cart | `{}` |
| update_cart_item | /api/cart/update | `{"dish_id":"D0001","quantity":0}` |
| swap_cart_item | /api/cart/swap | `{"dish_id":"D0001","replacement_id":"D0005"}` |
| edit_cart | /api/cart/edit | `{"expected_version":0,"changes":[{"action":"add","dish_id":"D0005","quantity":1},{"action":"add","dish_id":"D0008","quantity":1}]}` |
| restore_cart | /api/cart/restore | `{"expected_version":0,"source":{"kind":"yesterday","milder":true}}` |
| clear_cart | /api/cart/clear | `{}` |
| preview_order | /api/orders/preview | `{}` |
| place_order | /api/orders/place | `{"confirmation_id":"..."}` |
| track_order | /api/orders/track | `{"order_id":"..."}` |
| cancel_order | /api/orders/cancel | `{"order_id":"..."}` |

For `edit_cart` and `restore_cart`, read the current version with `view_cart` and supply it as `expected_version`. If you receive `CART_CHANGED`, fetch the cart again before reviewing the next action.

</details>

### Accounts and chat

Use `POST /api/auth/signup` with an email, a password of 10–256 characters and a nested `profile`. Login and logout use `POST /api/auth/login` and `POST /api/auth/logout`. Read or replace the profile with `GET` or `PUT /api/profile`. Supported diets are `veg`, `jain`, `eggetarian` and `nonveg`.

Send `POST /api/chat` with a body such as `{"message":"Suggest a spicy lunch under ₹300","language":"en"}`. Send the latest `turn_id` as `reply_to` on follow-ups. A stale reference returns HTTP 409. Extra approval requires the current turn ID.

With `Accept: text/event-stream`, chat emits tool events during execution, followed by text chunks and a final result. Expand the tool count in chat to inspect the trace. For order updates, open an authenticated GET stream at `/api/orders/<order_id>/events`.

## Conversation evaluation

The supplied sample has 40 cases across 13 distinct requests. The rules run passed **34 of 40** with **zero detected constraint violations**. Those successes include 17 matching orders, 11 appropriate refusals and six clarifications. An unavailable dish still counts against strict success, even if the simulated user accepts a substitute.

<!-- metrics:start -->

| Measured run | Strict success | Unavailable | Failed | Violations | Mean MCP calls | Mean latency | p95 | Estimate at configured rates |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Rules only, official](eval/reports/results.json) | 34/40 (85%) | 6 | 0 | 0 | 3.52 | 137.32 ms | 382.1 ms | $0 |
| [Qwen before ranking fix](eval/reports/qwen-before-ranking.json) | 28/40 (70%) | 6 | 6 | 0 | 3.13 | 3459.91 ms | 9183.02 ms | $0 |
| [Live local Qwen, official](eval/reports/llm-qwen.json) | 34/40 (85%) | 6 | 0 | 0 | 3.50 | 1973.19 ms | 4399.84 ms | $0 |
| [Archived OpenAI (gpt-6-luna), official](eval/reports/llm-openai.json) **Zero rates, bill unknown** | 34/40 (85%) | 6 | 0 | 0 | 7.40 | 3578.93 ms | 5868.38 ms | $0 |
| Rules only, regression | 83/83 (100%) | 0 | 0 | 0 | 3.71 | 73.3 ms | 174.56 ms | $0 |
| Rules only, extra cities | 27/38 (71.05%) | 11 | 0 | 0 | 3.55 | 59.45 ms | 171.77 ms | $0 |
| Rules only, conversation | 40/40 (100%) | 0 | 0 | 0 | 3.98 | 95.92 ms | 230.5 ms | $0 |

Local Qwen used measured inference in 34 of 40 cases, with 58 model calls, 7,297 input tokens and 496 output tokens. The archived OpenAI run used measured inference in 40 of 40 cases, with 121 model calls, 83,124 input tokens and 3,752 output tokens.

**OpenAI cost is unknown.** Both configured token prices were zero. The resulting $0 estimate is a placeholder and says nothing about the actual bill. Local Qwen has no provider fee. These figures exclude electricity and hosting. Gemini and Groq have no live scores here.

<!-- metrics:end -->

### Why six requests were unavailable

| Intent IDs | Why the original request could not be fulfilled | Observed response |
| --- | --- | --- |
| 5 | Pune has no paneer biryani | Suggested a paneer dish for ten. After acceptance, the ₹3,410 checkout required two approvals. |
| 15, 29 | No matching chicken biryani in Delhi or Pune | Offered another chicken dish for two and waited for acceptance. |
| 6 | Spice House 7 is absent from the catalogue | Stopped without choosing a different restaurant. |
| 20, 34 | No eligible dessert below ₹150 in Mumbai or Hyderabad | Kept the price limit and left the cart empty. |

The [evaluator](eval/checks.ts) checks the cart and order history against the original catalogue. It includes all tool calls through checkout. Latency sums the chat requests for each task and excludes startup, account setup and the time a person would spend deciding. The model runs above are saved measurements. Gemini and Groq have transport tests with simulated responses.

### Follow-up tests

Both rules and local Qwen passed 215 of 216 [multi-turn conversations](eval/README.md#stages-21-and-22). The remaining case tries to cancel an order during preparation. The order stays active. Genie returns `tracking` with the current status, while that test expects `blocked`.

On [100 additional conversations](eval/README.md#stage-23-first-run-and-replay), each planner passed 99 on the first run. “Within a minute” had produced a cart preview even though the delivery deadline was impossible. After the parser fix, both passed all 100 on replay. The replay uses the same prompts. The [evaluation notes](eval/README.md) explain the test design. The original [sample baseline](eval/reports/baseline.json) and [24 conversation cases](eval/reports/challenge-baseline.json) show why the sample alone was insufficient. The first sample run detected no violations, yet ten of those 24 extra cases exposed a constraint violation.

## Tests and reproduction

```sh
npm run verify
npx playwright install chromium
npm run test:web
npm run eval
```

The local checks cover 229 automated tests and 64 desktop and mobile browser tests. The speech tests simulate browser APIs. Test the actual microphone and installed voices on the target device.

Run `npm run smoke` with the server running to check MCP discovery and preview invalidation. Use `npm run eval:stress` and `npm run eval:holdout` for the two conversation suites. Add `-- --qwen` after local model setup to run either with Qwen.

For the 40 sample cases, use `npm run eval:qwen` locally or `npm run eval:llm` with a configured cloud provider. Set `LLM_INPUT_USD_PER_MILLION` and `LLM_OUTPUT_USD_PER_MILLION` to estimate cloud costs. Review changed reports before running `npm run reports:sync` to update the table. `npm run reports:check` checks the table without editing it.

## Deployment

The frontend uses React and Vite. The backend runs Express and SQLite in a single Node.js process. The Docker image seeds the catalogue during the build. It excludes the local Qwen model.

1. **Render.** Create a Web Service from the root [Dockerfile](Dockerfile). Set `PORT=3000`, `LLM_PROVIDER=rules` and the health check path to `/ready`. The server reads `RENDER_EXTERNAL_URL` by default. For persistent accounts and orders, mount a disk at `/var/lib/twiggy` on a paid instance. Free instances can lose local data on sleep, restarts or redeploys.
2. **Vercel.** Import the repository root. Set `BACKEND_URL` to the Render service’s HTTPS origin ending in `.onrender.com`. The [Vercel configuration](vercel.ts) builds `dist/` and forwards API, MCP and health requests to Render.
3. **Connect the two.** Set `FRONTEND_ORIGIN` on Render to the exact production Vercel URL, without a trailing slash. Redeploy the backend. Check `/ready` on both domains, try a chat preview and connect Inspector to the backend’s `/mcp` endpoint.

For a local container, run `docker compose up -d --build --wait` followed by `npm run smoke`. The [Compose configuration](compose.yaml) keeps the database in a named volume. The [public overlay](compose.public.yaml) and [Caddyfile](Caddyfile) support a single VM with `PUBLIC_ORIGIN` set to its HTTPS origin. See [runtime notes](ARCHITECTURE.md#runtime) for storage and proxy settings.

`npm run package:deploy` checks the report table and local documentation links, then writes `release/twiggy-genie.zip`. It excludes private environment files, SQLite data, downloaded model files and dependencies.

## Data and attribution

The map uses [Leaflet](https://leafletjs.com/) with [its license](web/public/maps/Leaflet-LICENSE.txt). The [bundled map data](web/public/maps) is adapted from [OpenFreeMap](https://openfreemap.org/) and [© OpenMapTiles](https://openmaptiles.org/) using [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). To regenerate only the public city layers, run `npm run maps:refresh` after seeding. This optional step downloads 54 public vector tiles and requires internet access. Normal installs use the checked-in files.

**Use city weather** sends the catalogue’s city centre to [Open-Meteo](https://open-meteo.com/). The request excludes the delivery pin, address and chat. The server caches results for ten minutes and falls back to meal time when the service is unavailable. Weather data © Open-Meteo under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See the [free endpoint terms](https://open-meteo.com/en/terms).
