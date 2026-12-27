# Commerce architecture

## Request flow

A single Express process serves the commerce API and the MCP endpoint. Both use the registry in [tools.ts](src/tools.ts). A registry entry specifies a route, tool name, Zod input and output schemas, and a handler. The handler receives an authenticated commerce instance. Tool arguments cannot select the acting user.

The MCP SDK uses stateless Streamable HTTP with JSON responses. Each request creates a server bound to one user. Carts, approvals and orders live in SQLite and survive client disconnects. The separate authenticated SSE route streams order changes.

## Browser client

Vite builds [the React dashboard](web/main.tsx) into `dist/`. Express serves the bundle and APIs on a single origin. Assets are local. The browser keeps the bearer identity and up to 30 chat exchanges in session storage. It clears them on sign-out or account changes. The server owns the cart and checkout state. After each chat turn the client refreshes both cart and order data.

The browser calls `POST /api/guest` for a fresh temporary user. Authenticated `GET /api/discover` returns menus from open restaurants in the user's delivery city, filtered by profile. The interface groups matching dish names, giving preference to options within the default budget. Manual cart actions use the same validated commerce handlers as the tools. Chat sends the last turn ID to `POST /api/chat` and displays tool progress as it arrives. `DELETE /api/chat` starts a fresh conversation while preserving cart items.

Authenticated `GET /api/orders` lists up to 50 recent orders for the caller. The browser subscribes to the three most recent active orders with fetch-based SSE so bearer credentials stay in headers. The order history and chat share the resulting status updates.

## Conversational ordering

[Chat](src/agent/chat.ts) authenticates each turn, rejects overlapping turns for the same user and checks the optional reply ID. It creates an MCP SDK client for the current request and connects to the server's own IPv4 loopback port. The destination is independent of request headers. When deploying, bind to `127.0.0.1` or `0.0.0.0` so the client can reach the listener.

[Conversation state](src/agent/conversation.ts) is held in memory per token for 30 minutes of inactivity. It includes the current question or approval, active limits and the last order ID. Process restarts discard the conversation and any pending chat action. The next turn restores unexpired safety limits from SQLite. A fresh preview can recover a saved cart. Confirmation IDs remain server-side during chat and expire independently after five minutes.

### Language handling

The chat handler first checks the session and the previous turn ID. [The language adapter](src/agent/language.ts) recognizes native scripts, regional words, common Roman spellings and local digits. Hindi and Marathi share Devanagari, so the adapter uses vocabulary and the previous reply language as cues. An explicit language choice controls replies independently of the request.

The adapter converts familiar wording into the same English ordering terms used by the existing planner. For example, a request for two dosas with a ₹600 ceiling becomes `order 2 dosa within 600`. The same text goes to restriction recording and the controller. A recognized limit can persist even if another word needs clarification. An unsupported allergy can block later writes. Ambiguous translated requests consume any pending approval and stop before the planner or cart tools act. A translated yes must match the whole message before filler words are removed.

[Reply formatting](src/agent/replies.ts) combines [translated labels](src/languages.ts) with actual cart, order and offer data. The model does not generate receipt totals or approval buttons. The confirmation ID stays in server memory. The JSON response and final stream event include the selected language. The client also uses it for read-aloud. The browser microphone still fills a draft that the user reviews before sending.

A small local vocabulary makes supported phrases testable offline and keeps one set of checkout rules. Free-form phrasing and dialects can fall outside that vocabulary. The official task benchmark and the separate language tests measure different things.

### From a description to a menu suggestion

[The description parser](src/agent/meaning.ts) separates excluded dishes and cuisines from positive wishes before ordinary dish extraction. For example, “anything except Chinese” leaves the cuisine filter open and excludes the Chinese category. The parser uses whole catalogue terms. The server reads the original message for safety constraints before it removes any food descriptions. An exclusion by name cannot establish the absence of an ingredient.

The optional `preferences` object on `recommend_dishes` contains styles, terms to omit, a comparison food and a price or speed priority. In cloud mode the existing interpretation call can return validated style labels and a confidence category. The controller asks a question on uncertainty and only uses inferred styles for read-only discovery. This confidence category is a model judgement, with no probability calibration. Local rules also work without a provider. Qwen keeps its existing constrained tool-selection role.

[The menu index](src/semantics.ts) represents each base dish as a set of words and descriptive features. A few reference foods outside the menu have hand-written feature sets. For example, pizza shares flatbread and filling features with paratha. The cosine score is the number of shared features divided by the square root of the product of the two set sizes. A comparison skips the original dish and scores below 0.25. This cutoff is a heuristic. Allergy, diet, availability, price, ETA, location and cart restrictions are checked independently. Among eligible dishes, budget fit comes first, followed by any price or speed priority, similarity and the existing ranking. A matching food description cannot create a menu item or authorize a cart write.

A pending question distinguishes a headcount from a budget. A numeric answer fills that field, and the controller merges restrictions from both turns. The offer remembers the search preferences for another option. A group suggestion assumes one portion per diner and leaves shared cart membership unchanged. Accepting an offer creates a preview. Checkout requires its own approval.

### Reaction and spice handling

[The intent parser](src/agent/intent.ts) checks for reaction language and inspects the trigger in its own clause. The controller applies restrictions before any model call. A standalone warning consumes the pending chat action and skips dish selection. When the trigger is a single supported ingredient and a distinct clause explicitly requests food, the controller saves the exclusion and processes only that request. It treats a reaction to a prepared dish as unresolved. The existing session restriction then blocks cart additions and checkout, including through MCP. Clearing the cart resets the unresolved flag while keeping recorded ingredient exclusions. These English patterns and the seven menu labels have limited coverage.

A negated heat phrase sets a maximum spice of 1 before positive spice matching. A fresh, explicit change can replace spice bounds left by an unsuccessful search. Other restrictions still combine conservatively. The controller preserves the full name of common rice preparations so that an unavailable variety cannot silently turn into a broad rice order.

### Remembering a mild preference

[The parser](src/agent/intent.ts) distinguishes a standalone preference, a dish request and a relative edit. “Keep it mild” saves a preference. “Order dosa, not too spicy” searches for a specific dish. “Less spicy” compares against the previous selection. [Regional interpretation](src/agent/language.ts) recognises heat followed by negation, such as “teekha nahi”, and leaves uncertain commands blocked.

The controller handles a standalone preference before calling a planner. It applies the remembered maximum of 1 to later searches, alternatives and past favourites. Checking the heat of the current dish is read-only and retires the pending chat approval. A fresh explicit heat request can replace the preference. The chat command “clear cart” resets it.

A standalone mild preference also sets a flag in the existing SQLite session limits. [Commerce](src/commerce.ts) invalidates old previews and checks the actual dish levels when adding portions, previewing and placing an order. The flag applies to the requesting login. It does not change other diners’ taste preferences. An existing hotter item can still be removed. No new MCP tool or model training is needed.

### Handling misspelled exclusions

[The spelling resolver](src/agent/allergens.ts) runs before language interpretation so that a translated dish name cannot hide a recognised exclusion. It compares words near a restriction or reaction cue against the same seven categories used by the exact matcher. A short list of previously supported spellings still works independently. The distance counts an insertion, deletion, replacement or adjacent swap as one edit. A unique match one edit away with both words at least five letters long is applied and announced. Shorter matches and selected two-edit matches need clarification. A tie between categories goes through the unverified allergy guard. The matcher has limited vocabulary and can miss unfamiliar expressions.

Pending ingredient questions live in session limits alongside confirmed exclusions. Chat, web cart actions and MCP all use [the same checkout guard](src/commerce.ts). A changed limit invalidates an earlier preview. Saying “yes” cannot resolve an ingredient question. Naming the exclusion explicitly resolves that question and saves the restriction. Genie asks for a fresh order so an old request cannot be replayed. Clearing the cart leaves these spelling questions in place.

### Recognising a craving

[The classifier](src/agent/cravings.ts) fits a one-nearest-neighbour model at startup from six groups of labelled phrases. It compares short word windows using cosine similarity between sets of three-character sequences, including word boundaries. Phrases shorter than six characters need an exact feature match. Longer phrases need a score of at least 0.81. The similarity score measures character overlap. The model can recognise small spelling variations. New meanings still need examples and regression tests.

The parser separates restaurant names before classification and preserves specific dishes. It handles unsupported sugar limits, negation and conflicting flavours before recommending anything. A dessert request does not inherit an earlier minimum spice level. Allergy exclusions, upper spice limits and spending caps remain in force. For example, a sweet craving uses the Desserts category, while an order from Sweet Corner stays tied to that restaurant. An ordinary craving runs the read-only recommendation tool. An explicit order goes through the normal filtered search and preview. A cloud interpretation cannot supply a replacement query or turn a recognised craving into a write.

The training phrases contain no prices, dish IDs, user conversations or expected evaluation answers. This runs alongside the configured planner. It leaves Qwen and provider weights unchanged.

### Deciding whether to ask or act

The [parser](src/agent/intent.ts) extracts quantities, prices, diet and allergen labels before dispatch. Known exclusions are unioned across the whole chat, including negation, refusal and cart inspection. Unknown declared allergies block checkout. An ambiguous mention of a known label is excluded. An explicit request for a named dish such as egg fried rice can explain a positive ingredient mention. Neither this nor a model suggestion can override an existing exclusion. Diet restrictions only tighten. Explicit spending caps survive edits until clear or successful checkout. These chat preferences leave the account profile unchanged.

The controller asks one focused question for a preference statement, missing criteria, a bare list of dishes or an ambiguous edit target. It distinguishes a suggestion from an add request and resolves explicit quantities before selection. A swap for something milder requires lower spice within the same estimated course. Course comes from dish names because the dataset provides no course field. Shared preparation words rank first. A missing compatible replacement prompts a question and leaves the cart alone. A newer spice request replaces the earlier spice bound. Clearing the cart resets spice memory and keeps stated allergies.

### Conversational references

[Reference parsing](src/agent/references.ts) distinguishes a numbered suggestion from a basket position, a request to undo and an explicit reorder. The controller resolves references before model planning. A request to show an option is read-only. An explicit request to take it looks up the original dish ID in the current filtered menu and checks the live cart version. Missing and conditional references prompt clarification.

The session keeps at most eight option records tied to the same cart version. Repeating the price or ingredient list retains the number. The undo snapshot holds item IDs, quantities, dietary limits and a version. It contains no approval ID. A successful chat edit can enable one undo when a nonempty previous basket is known. Clearing, placing an order or starting a new chat discards it. Session expiry or a process restart also loses conversational references. Order history remains in SQLite.

[Commerce](src/commerce.ts) resolves the history source of `restore_cart` inside the write transaction. It looks up only the caller's non-cancelled orders, newest first. For yesterday, the query starts at midnight and ends just before the next midnight in India. It includes only the owner's contribution to a group order and skips guest-only orders. The response contains a fresh cart quote without historical addresses, guest names or old order IDs. A milder request can change variants within the same dish and restaurant. It fails if any heated line cannot be made milder, or if the entire basket is already at the minimum spice level.

A live group or remaining guest contributions prevent full-cart restoration. The server validates versions, quantities, delivery city, dietary restrictions, exclusions, costs and active chat limits before one save. Each nonempty recalled basket gets a fresh preview bound to its version. The previous checkout token cannot approve it.

### Combined cart edits

The [batch parser](src/agent/batch.ts) handles explicit English requests with two to six independent changes. It uses the existing quantity, dietary, allergy, spending and ETA parsers. The controller resolves each edit target against a single cart snapshot. For a new basket, it searches for a candidate restaurant and reads the full eligible menu of each match because search returns only three example dishes per restaurant. For an active cart it reads only the current restaurant. The controller selects a low-cost combination and declines the request when an item cannot be supplied. Cheaper swaps use the same estimated course and avoid dishes separately requested by name.

The controller sends one typed `edit_cart` call with the observed version. [Commerce](src/commerce.ts) obtains the SQLite write lock, verifies that version, applies changes to a temporary map and quotes the final basket. A dish ID cannot participate in two changes. All constraints are checked before the shared save reconciles guest portions, increments the version once and invalidates earlier approvals. A failed transaction leaves the stored lines and version intact. Independently recorded chat restrictions still apply after an unsuccessful request.

A nonempty result gets one separate `preview_order` request with the committed version. This extra check prevents an intervening guest edit from being presented as the user's own change. A preview failure after a successful commit requires a fresh cart review. An empty result skips the preview. Existing checkout, expiry and extra-approval rules still apply. For a new combined basket over the default budget, accepting the quoted items only adds them for review.

### Model boundary

[Provider selection](src/agent/provider.ts) chooses rules, [Gemini, Groq or OpenAI](src/agent/cloud.ts), or [local Qwen](local-model/index.mjs). Cloud models first call `interpret_request` and record wants, avoids, allergies, diet and an optional dish `query`. The controller preserves an exact catalogue dish and explicit portion count from the request. It can use the model's query to resolve less specific wording. It never treats the free-text wants sentence as a dish. If the model gives no query, a parser guess is kept only when it is a real catalogue dish name. The live [selection loop](src/agent/loop.ts) then starts with the user request, up to six bounded prior request and outcome records, effective filters and a cart summary. Cloud transports use compatible chat completions. Tool calls and their structured results return to the model on successive steps. A proposed swap is checked in code: the replacement must be the same kind of dish, and milder when the user asked for that. Otherwise Genie asks and leaves the cart unchanged. Qwen uses constrained decoding for a subset of these actions. The legacy single-call adapter requires an injected transport and is outside runtime provider selection.

Only read operations run during inference. Search merges profile, cart and chat limits, divides the remaining explicit cap by quantity and filters eligible items. A model-proposed cuisine changes ranking. A user-specified one filters results. Menu lookups are limited to returned restaurant IDs, and results are filtered again. Model context excludes restaurant descriptions, bearer tokens, confirmation IDs and stored delivery addresses. Tool data is JSON. Only allowlisted function names and strictly validated arguments can trigger actions.

Selecting an ID from the latest results ends inference. The server applies at most one requested mutation, merging restrictions again at the MCP boundary. Cart and preview reads have empty input schemas. The controller checks the quote against chat restrictions before exposing a confirmation. The model has no checkout or cancellation capability. Invalid model calls cannot directly write to the cart. Cloud interpretation or selection failures can fall back to the local rules controller. Its decisions still pass through the same commerce checks. Cloud interpretation precedes up to five selection calls. Each model request has a 15-second timeout and the selection loop has a 30-second deadline. Each individual MCP call has its own eight-second timeout. A transport failure after a commerce mutation can still require the user to inspect the saved cart.

The agent obtains offers through MCP, applies any remaining cart constraints and ranks matches by budget fit, dish rating, ETA and price. A request for several dishes prompts the user to choose one first. If a compound dish is unavailable, Genie can propose a related dish and wait for acceptance. A request for a cheaper recommendation sets a temporary per-portion ceiling below the previous price. A milder recommendation must have a lower spice level. Both paths retain the original spending limit and exclusions and check the cart version.

### Preference memory

The read-only `get_usual` tool reads up to 50 recent orders for the authenticated user. It skips cancellations and counts how often each dish appeared, breaking ties by recency. The server joins those IDs to today's open menus for the current city, diet and allergens. The result contains live offers, restaurant details and counts. Historical addresses and order identifiers stay out of the response.

When asked for a usual dish, Genie additionally checks the current cart, requested quantity, budget, delivery time and other active restrictions. A match starts a suggestion. One approval adds it to the cart, then a fresh preview requires approval for checkout. The history survives a fresh chat or server restart through SQLite.

Only the chat controller handles approval and cancellation. It consumes the previous pending action at the start of each accepted turn. A suggestion, a preview and a cancellation request have separate approval paths. Above the spending threshold the controller needs a reply tied to the new warning. Checkout still performs its own transactional checks. Streaming sends tool progress immediately, then splits the completed response into text events.

### Accepting a substitute

If a named dish is unavailable, the existing search can propose a different dish sharing an ingredient. The controller keeps the original request, shared ingredient, offered menu item, quantity, restaurant, search limits and cart version in the pending suggestion. The reply exposes the display information through `offer` and `offerInfo`. The server keeps authority over the chosen ID.

[Offer replies](src/agent/offers.ts) resolve before model planning. “Add it” previously started a fresh search that could select an unrelated dish. A complete acceptance now uses the stored offer directly. A recognised price or menu question reuses the proposal after checking the cart version. A refusal consumes it. A new suggestion replaces the old one. The same rules apply to ordinary suggestions, with the substitute explanation shown only when a named request was unavailable.

[Commerce](src/commerce.ts) checks `expected_version` inside the same transaction as the addition. This closes the gap between checking a shared cart and writing to it. The version is a one-use condition on the add request, so it is excluded from saved cart restrictions. All existing diet, allergy, quantity and total checks still apply. Adding creates a preview with a new confirmation ID. Only a subsequent checkout approval can place the order.

### Resolving a cancellation

[The cancellation parser](src/agent/cancellation.ts) reads complete requests before model planning. It preserves hyphens in order IDs. The controller remembers the last order placed in the conversation separately from the order shown in the preceding reply. This lets “cancel it” after tracking refer to an older order while “cancel my last order” still selects the latest placement. A pending suggestion or cart preview takes priority for “it”. Dismissing that action leaves the cart and all placed orders unchanged.

The controller calls `track_order` to check ownership and status. It stores the chosen ID in a pending cancellation and displays the items, total and ID. Only a separate cancellation approval can call `cancel_order`. A checkout reply such as “place it” cannot authorise cancellation. A stale reply is rejected by the chat handler. [Commerce](src/commerce.ts) checks ownership and the current stage again inside the cancellation transaction. If preparation started while the user was deciding, the order remains active.

### Contextual recommendations

[The chat controller](src/agent/conversation.ts) recognises an explicit request for weather, the current meal, order history or a cart pairing. It calls the read-only `recommend_dishes` MCP tool. The dashboard uses the same handler through `POST /api/recommendations`. The handler loads a fresh cart with active restrictions and returns its version. Asking for alternatives keeps the meal, weather and original constraints in the pending suggestion. A version change invalidates acceptance. The existing add, preview and checkout checks still run.

[The ranking function](src/recommendations.ts) first checks open restaurants, city, the current restaurant if any, dietary restrictions, allergens, quantity, spice, rating, price and delivery time. Projected cost includes every portion. The longest ETA in the proposed cart determines the delivery time. An explicit cap rules out over-limit options. A profile budget gives affordable options priority and keeps the existing above-budget approval flow.

Within each budget group the scoring rules are deliberately small and explainable.

| Signal | Points |
| --- | --- |
| Dish name matches a weather style | 5 |
| User chose this dish on one, two or at least three past orders | 4, 5 or 6 |
| The dish complements another item in the cart, such as rice with dal | 4 |
| Adding it keeps the current cart ETA | 3 |
| Dish name matches this meal | 3 |
| Only the cuisine matches this meal | 1 |

Ties favour shorter delivery, higher dish rating, lower unit price and then dish ID. Sizes count as the same dish for variety and history. When requested, history considers up to 50 recent orders on the account, excluding other cities, cancellations and guest portions. Each dish counts once per order. The response exposes the matching reasons and current quotes. It omits past order IDs, guest identities and addresses.

[Meal time](src/meal.ts) uses IST. Breakfast starts at 05:00, lunch at 11:00, the afternoon snack at 16:00 and dinner at 19:00. From 23:00 until 05:00 it suggests a snack. Explicit meal choices override the clock.

[City weather](src/weather.ts) is separate from ranking. A user click triggers a four-second request to Open-Meteo for the catalogue centre rounded to two decimal places. The server validates the response and timestamp, shares in-flight requests by city and caches success for ten minutes or failure for thirty seconds. Rain takes precedence. Otherwise 30°C or higher is hot, below 20°C is cool and mild has no weather bonus. Manual weather and chat cues work offline. The model never needs to supply a weather URL.

## Short follow-ups and visible memory

After a turn, the controller returns a snapshot for the [Memory panel](web/ChatMemory.tsx). The panel combines chat exclusions with the profile and cart. A limit change is a new chat message. The server checks the current basket and warnings, discards old choices on a successful change and requires a new search. A failed capped search can report the minimum menu price after applying all other search filters. The minimum is diagnostic information only. It cannot be accepted as a pending offer.

The [topic model](src/agent/topic-memory.ts) is a 16-cell LSTM. It reads up to six categorical events, including topic switches, filters, questions and resets. It can recall rice, desserts or one of four meal categories. A short follow-up may use a topic only when the model score reaches 0.85 and the same topic actually occurred after the last reset. Otherwise Genie asks for the food type. A resumed search runs through the usual recommendation tools. The model has no authority to edit a basket, set restrictions or approve an order.

The [training script](local-model/train-memory.py) uses synthetic event sequences with a fixed seed. It never reads customer chats or evaluation cases. Running `python local-model/train-memory.py` with CPU PyTorch installed regenerates [the weights](src/agent/memory-weights.json). Node runs inference using these weights without Python or a network request. This small model learns a task that a deterministic last-topic tracker could also perform. Its synthetic accuracy measures event recall only. We have no evidence that it beats a simple tracker on natural conversation. Qwen weights are unchanged.

## Catalogue and delivery

[Catalogue loading](src/catalogue.ts) validates all 120 restaurants and 3,000 dishes at startup. A field allowlist drops restaurant descriptions, including instructions embedded in the dataset. Restaurant availability follows the supplied `is_open` flag. Original IDs remain unchanged. The data contains 430 dishes with spice level zero, so filters accept 0 through 5.

Search starts with open restaurants in the delivery city. Each returned dish must meet all applicable filters. Results rank restaurants by rating and then by fastest matching ETA. The menu endpoint shows profile-compatible dishes, including any listed allergens. Allergen validation depends on the supplied labels. The dataset contains no kitchen cross-contact information.

Travel time equals the ceiling of the Haversine distance in kilometres divided by 18 km/h and converted to minutes. For a profile without coordinates, the origin is the mean location of restaurants in the selected city. Text addresses are displayed as provided. A cart uses the longest preparation time plus one trip. The simulator adds no fees.

### Interactive maps

[The map builder](scripts/maps.mjs) reads only the seeded restaurants and public OpenFreeMap vector tiles. For each city it projects a three-by-three tile grid onto one SVG coordinate system, extracts roads, green spaces, water and place labels and stores the exact catalogue centre. The [Leaflet view](web/CityMap.tsx) loads one same-origin JSON file on demand. Paths are rendered as geometry and labels use plain text. Browser geolocation remains disabled. Tests compare every bundled centre to the server's calculation and check coverage of the open restaurants.

[Explore](web/maps.tsx) groups matching dishes by restaurant before deduplicating dish names. This keeps two restaurants selling the same dish selectable. It reuses authenticated discovery results, including active exclusions, and the existing cart actions. The map only displays distance. The server still computes travel minutes using the same [Haversine function](src/geo.ts), validates the cart and owns confirmation. The picker edits the profile draft. Saving a changed pin invalidates the previous preview.

Each new order stores its pickup location, delivery point and whether the customer set a pin. Only the owner's order history includes those endpoints. The narrow tracking schema strips them from tool results. Existing orders without these fields still parse. During the simulated delivery phase, the browser interpolates along the line from restaurant to destination using the original checkout timestamp. The existing status event stream controls when the marker appears and disappears. Clock skew can affect its visual position. A changed address cannot move an earlier order.

Moving the delivery pin changes the distance and ETA. The server invalidates outstanding previews. Existing orders retain the original endpoints.

## Cart and checkout

[Commerce](src/commerce.ts) enforces one restaurant per cart. It calculates all amounts from catalogue prices. A vegetarian profile allows veg dishes, a Jain profile additionally requires the Jain flag, and an eggetarian profile allows veg and egg dishes. All profiles enforce exclusions. Additional dietary limits and `max_total` on add can only tighten an existing cart. Emptying the cart resets these extra conditions.

A profile budget is a default spending preference. A total above that preference or above ₹2,000 requires a second confirmation. An explicit `max_total` is a hard limit that blocks the mutation. Search filters such as `max_price` apply to individual dishes. Clients must pass an explicit order cap to `add_to_cart` when the user gives one.

The confirmation ID lives in commerce code because a model response cannot establish ownership, freshness or single use. An unqualified approval consumes only the latest pending preview. A mixed response such as “ok but make it two” edits and previews again. Neither an injected description nor a model tool proposal can advance the approval state.

Each preview replaces the user's previous preview. SQLite stores a digest bound to the issuing bearer session, the user, cart version, total, confirmation step and five-minute expiry. Another login can view the same cart but cannot redeem that confirmation ID. Profile or cart changes invalidate the preview. The chat sends the expiry timestamp to the browser so it can replace an expired checkout button with a review action. The server checks the deadline independently. Checkout rechecks the quote and approval inside a write transaction. When extra confirmation is required, the first call replaces the ID and returns `CONFIRM_AGAIN` without creating an order. A successful checkout saves the order snapshot, clears the cart and consumes the approval atomically.

Genie records locally recognized restrictions before the first asynchronous call. SQLite keeps one row in `chat_limits` per bearer session, keyed by the session digest. This closes the gap between declaring an allergy and making the first cart addition. The row contains diet, allergen labels, explicit total and a flag for unverifiable allergies. The original message is never stored there.

Because logins share a cart, commerce combines restrictions across the account's active sessions. It uses the strictest diet, the union of exclusions and the lowest explicit cap. A new restriction revokes outstanding previews. Menus and Explore filter known diet and allergy restrictions. Group changes, cart writes, preview and placement recheck the combined limits inside a transaction. A conflicting cart remains readable and can be cleared. A successful nonempty write also records the merged restrictions on the cart.

Temporary chat limits expire after 30 minutes of inactivity and end on new chat or logout for that session. Clearing the cart in chat resets the spending cap and unverifiable-allergy block but retains known allergens and diet. Starting a new chat does not relax restrictions already stored with a nonempty cart. Saved profile restrictions cover all sessions. For an external MCP client, restrictions mentioned only in that client's conversation must be passed to the tools. The catalogue cannot establish kitchen cross-contact safety.

A confirmation ID proves a preview was issued. An external client controls whether it actually waits for a human reply. The MCP service cannot independently observe that conversation.

## Order lifecycle

Elapsed time from the persisted creation timestamp drives the simulator. This preserves progress across restarts without background jobs.

| Elapsed time | State | Cancellable |
| --- | --- | --- |
| 0–29 s | PLACED | Yes |
| 30–59 s | ACCEPTED | Yes |
| 60–89 s | PREPARING | No |
| 90–119 s | OUT_FOR_DELIVERY | No |
| 120 s onward | DELIVERED | No |

Cancellation records a permanent terminal state. An SSE subscription checks ownership and token validity at connection and on each one-second poll. It emits changes and closes at a terminal state.

## Group invitations and individual portions

The authenticated host creates a 30-minute invitation with `POST /api/group`. Its random key travels in the URL fragment and then in the `X-Group-Key` header. Each guest tab creates a separate random `X-Member-Key` and keeps it in session storage with that invitation's settings. The server identifies a participant by a digest of both keys. The nickname is a display label. Neither key is an account token. A shared link grants menu access and one-portion additions. Anonymous clients can still use the original add endpoint. Editing portions and marking readiness require a member key. A duplicated browser tab may inherit session storage, so use independent tabs for different participants.

| Operation | Checks and result |
| --- | --- |
| `POST /api/group/menu` | Returns the eligible menu, expiry, version, pause state and the caller's own portions. Optional `preferences` contain a diet, allergen list and personal rupee limit. |
| `POST /api/group/add` and `/api/group/remove` | Take a dish ID and current version. Add or remove one portion. Removal checks the participant's contribution. Only the host can clear the final portion. |
| `POST /api/group/ready` | Sets the caller's `ready` flag using the current version. Readiness is advisory. It cannot authorize checkout. |
| `GET /api/cart` | Returns the authenticated owner's cart and itemized contribution breakdown. The ordinary MCP cart and order schemas exclude participant names. |
| `POST /api/group/pause` and `/api/group/quantity` | Require owner authentication and the current version. Pause or resume guest changes, or edit a combined cart quantity. |
| `DELETE /api/group` | Host revokes access. Existing contributions stay on the current bill. |

[Commerce](src/commerce.ts) checks the invitation, host restrictions, pause state, version and ownership under one SQLite write lock. The [contribution records](src/groups.ts) store guest quantities by dish. The host owns each line's remainder. When the host decreases a combined quantity, host portions are removed first, then guest portions in reverse join order. A host replacement belongs to the host. Reducing someone's portions clears that person's ready flag. A transaction rolls back both the portion edit and the cart edit on failure. Each accepted change invalidates prior previews. Pausing also requires a fresh review.

Personal filters are supplied by the guest tab on each request. The server checks them against the caller's choices when adding or marking ready. They are optional self-selected preferences and never relax host restrictions. A guest can remove a personal selection that no longer fits a tighter filter. Host account data, delivery details, other participants' choices and checkout IDs stay outside the guest response.

The host polls visible shared carts every three seconds. Visible guest menus refresh every twelve seconds and on focus. A stale write prompts another review without automatic replay. Reissuing the link, changing the profile, signing out, clearing the cart or placing the order closes the invitation. Rotating the key cuts off earlier guest editing rights. The saved order keeps the final itemized amounts for the host. Equal splits are display estimates in whole rupees, with remainder rupees assigned in display order. There is no payment processing.

If two guests each add the same dosa, the cart combines their portions. The restaurant sees one line for two portions. Separate guest records preserve ownership. Removing one guest's portion and invalidating an outstanding preview happen in the same transaction. If checkout wins the race, the invitation closes before any further guest change.

## Runtime

[Storage](src/database.ts) uses SQLite with foreign keys and write-ahead logging. Passwords use scrypt with a random salt. Bearer and preview secrets are generated from 32 random bytes and stored as SHA-256 digests. Test users have no password or access to any prior account.

The [public Compose overlay](compose.public.yaml) requires `PUBLIC_ORIGIN` and places Caddy at a fixed private IP. Express trusts forwarded headers from that address. Only the proxy publishes public ports. The API listens on port 3000 inside Docker, with a loopback binding on the host. The SQLite volume and proxy certificate storage are persistent. A single server owns in-memory chat state. A restart keeps the cart and orders while discarding chat history. Review the [operator steps](README.md#deployment) before publishing.

The default host is `127.0.0.1` and port is `3000`. Environment variables `HOST`, `PORT`, `DATABASE_FILE` and `PUBLIC_ORIGIN` override runtime settings. On Render, `RENDER_EXTERNAL_URL` supplies the backend origin unless `PUBLIC_ORIGIN` overrides it. Set `FRONTEND_ORIGIN` to the exact production Vercel origin to allow browser requests from that site. The [routing configuration](vercel.ts) forwards API, MCP and health requests to `BACKEND_URL`. A remote instance needs HTTPS, persistent storage and a proxy that allows streaming. The local design assumes a single writable database volume. Public hosting also needs a retention policy for disposable evaluation accounts.
