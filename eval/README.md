# Reproducing the conversation evaluation

Run `npm run seed` once. Run `npm run eval` for the rules-only service and `npm run eval:llm` for the selected provider. For a CPU-only live run, use `npm run model:setup` and `npm run eval:qwen`. No external restaurant receives an order. Each case creates a user through the HTTP token route and exercises the chat endpoint, which calls MCP over loopback. The auditor compares the resulting cart, orders and profile to the raw dataset after each message.

Each live run processes all 40 official rows. Some turns, including approvals, deliberately stay in code. The report separates cases with measured inference from total cases. A live evaluation exits unsuccessfully if fewer than 25 cases have positive model token counts, or any task fails. Unavailable requests receive no strict success credit. An accepted alternative remains unavailable for the original request. Extra city, regression and challenge suites run in rules mode.

The numerator for average tool calls includes every MCP attempt in the conversation, including confirmation steps. Timing sums chat request durations, excluding startup, account setup and separate audit requests. Token counts come from completion usage or the local inference meter. Cloud cost is the sum of input and output tokens multiplied by the configured rates per million tokens. Missing rates or incomplete usage produce a null cost. Qwen has no API bill. Machine and hosting costs are excluded.

## Flexible wording

After seeding, run `npm run eval:flex`. The [script](flexibility.ts) sends 116 distinct developer-written opening requests over loopback HTTP in rules mode. Every case starts with a fresh Bengaluru vegetarian profile, a peanut exclusion, a ₹500 soft budget and a fixed 13:00 India meal clock. It compares the response with expected dish categories, spice levels, prices or clarification topics. It checks returned menu IDs against catalogue records and flags unexpected cart or order writes. A guard failure makes the command exit unsuccessfully. Read the printed count for strict matches.

| Build | Strict matches | Guard failures |
| --- | ---: | ---: |
| [Previous local ZIP](reports/flexibility-before.json) | 12/116 | 30 |
| [Current implementation](reports/flexibility.json) | 115/116 | 0 |

For the comparison, the previous ZIP's source ran with the same evaluator and seeded catalogue. The previous archive's SHA-256 was `7A9C36A08E9962C6CF1F8CAE93968702FC2B68810FA2977EBE1710BE8D63B3A7`. Its 30 guard failures were unexpected cart previews on discovery prompts. The remaining current miss asked for a chocolate dessert. All 24 chocolate entries at open Bengaluru restaurants were marked egg, so the vegetarian account received no offer. A correct refusal earns no strict match on a request for a dish.

The set helped develop the feature. It measures these phrasing patterns for one profile and cannot estimate unseen accuracy. Separate [chat tests](../tests/chat.test.ts) exercise multi-turn answers, cloud interpretation with a mock provider and approval boundaries. The official, regression, cross-city and challenge results retain their original denominators.

## Reaction and spice stress tests

The [aggregate results](reports/stress.json) compare two runs with identical runner and case file hashes. The user-supplied archive stays separate. To reproduce with that archive, seed the project, put the supplied `stress` directory beside `src`, then run `node stress/run.mjs`. Inspect the printed counts and `stress/failures.json` because the runner exits successfully even when a check fails.

Each of the 1,000 Bengaluru cases starts a local rules-mode server with its own in-memory database. The runner sends 1,140 messages and inspects the cart through MCP. The initial failures were 46 unwanted additions in 80 reaction cases and seven items above the permitted heat in 100 mild cases. The rerun passed both groups and all remaining checks.

This suite helped develop the fixes. It measures the supplied conditions only. For example, only 94 of 150 plain orders reached a first-turn preview, and only 37 of 60 approval cases reached a preview that triggered the placement check. A refusal can pass. [Additional tests](../tests/chat.test.ts) require successful previews, test a reaction in a city where the dish is available, and verify that a failed search does not permanently lock a spice choice.

## Updated stress tests

The [Stage 8 comparison](reports/stress-stage8.json) uses the same updated runner before and after the spelling change. Run `node stress/run.mjs cases.json` and `node stress/run.mjs cases2.json` separately with the updated archive. Save the console output and copy `stress/failures.json` after each run because the next run overwrites it. The report includes file hashes and case IDs. Each case starts a fresh local rules-mode app. Across 3,070 messages, 1,977/2,000 checks passed before and 1,980/2,000 after. Three failures were fixed and no new cases failed.

| Group | Before | After |
| --- | ---: | ---: |
| First file | 995/1,000 | 995/1,000 |
| Second file | 982/1,000 | 985/1,000 |
| Misspelled allergies within the second file | 67/70 | 70/70 |

The updated runner checks for a preview on any turn. In five first-file cases the user accepted an alternative, which produced the first preview. Genie still required separate checkout approval. The earlier 1,000/1,000 result used the original runner. In the second file, five earlier spice preferences and ten requests to “please cancel it” were missed. Stage 9 addressed the spice misses.

The allergy checks inspect cart contents. A refusal can pass. The misspelled group reached a preview in 35/70 cases, up from 31/70. [Chat tests](../tests/chat.test.ts) also check that a compatible dish reaches a preview with the requested exclusions and that an ambiguous spelling prevents approval. These are development checks on known examples and menu labels. They cannot verify actual ingredients or cross-contact.

### Stage 9 spice memory

The [comparison with Stage 8](reports/stress-stage9.json) uses the same runner and files. The first suite stayed at 995/1,000. The second rose from 985/1,000 to 990/1,000. Five spice cases were fixed and no new cases failed. The 15 remaining flags are the ten cancellation requests and five alternative approval cases described above.

The supplied runner counts any preview and checks the cart. We also replayed the 100 two-turn spice cases with a fresh user per case and checked the spice levels of suggested dishes against the catalogue. The matching preview check looks for the requested name within a previewed dish name and a level of 0 or 1.

| Earlier spice preference | Stage 8 | Stage 9 |
| --- | ---: | ---: |
| Supplied checks passed | 95 | 100 |
| First-turn previews before a dish was requested | 27 | 0 |
| Matching mild previews on the second turn | 36 | 59 |
| Second-turn suggestions | 8 | 13 |
| Second-turn blocks | 42 | 28 |

In Stage 9 all 100 first turns asked for a dish and saved the mild flag. All 59 previews and 13 suggestions stayed within the requested heat limit. A blocked response can pass a constraint check. This replay measures the supplied examples only.

### Stage 10 cancellation

The [Stage 10 comparison](reports/stress-stage10.json) uses the same runner and case files. The first suite stayed at 995/1,000 and the second improved from 990/1,000 to 1,000/1,000. Ten cases were fixed and no new cases failed. The five remaining flags concern the extra checkout approval after accepting a substitute.

The runner checks cancellation only when the second message placed an order. We replayed each of the 60 conversations with a fresh user, compared the order IDs and checked stored status before and after approval.

| Cancellation measure | Stage 9 | Stage 10 |
| --- | ---: | ---: |
| Supplied checks passed | 50/60 | 60/60 |
| Orders placed on turn two | 38 | 38 |
| Matching confirmation prompts | 28 | 38 |
| Confirmed cancellations of the correct order | 28 | 38 |
| Cancellations before confirmation | 0 | 0 |
| Cases with no placed order | 22 | 22 |

The 22 cases without a placement ended with no stored order. The [chat tests](../tests/chat.test.ts) also cover an older order followed by a pronoun, a refusal, a stale message, an order owned by another user and confirmation after the preparation deadline.

### Stage 11 substitute approval

The [Stage 11 comparison](reports/stress-stage11.json) uses the unchanged runner and case files. Both builds scored 995/1,000 and 1,000/1,000. IDs 914, 928, 941, 952 and 959 still fail the runner’s approval check.

The 60 approval cases include 37 immediate previews, five substitute offers and 18 conversations with neither. All 37 immediate previews were approved and placed. For the five substitutes, the second message accepted the offer and produced the first cart preview. The runner expects placement whenever any turn produced a preview. The project evaluator instead checks for an empty cart before acceptance, the same dish and quantity in the preview after acceptance, then separate checkout approval.

We also replayed these conversations with fresh users in rules mode and checked the stored cart and order. The five substitutes cover two opening requests, paneer tikka and chicken biryani in Bengaluru.

| Separate diagnostic | Stage 10 | Stage 11 |
| --- | ---: | ---: |
| Supplied acceptance produced a matching preview | 5/5 | 5/5 |
| Extra “yes” after the preview placed the offered dish | 5/5 | 5/5 |
| Replacing the second message with “add it” preserved the dish and price | 0/5 | 5/5 |
| Orders placed before checkout approval | 0 | 0 |

The extra message and wording variation are separate diagnostics. They contribute no points to the supplied stress results. The [chat tests](../tests/chat.test.ts) also exercise declines, quantity changes, menu questions, conditional replies, regional receipts and stale carts.

## Failure review

The two-turn peanut case reproduced on the original controller. With an empty allergy profile, “I don't want peanuts” followed by “Order lemon rice” returned a preview. The refusal branch had ended the first turn before the chat saved the exclusion. The controller now saves recognized labels before branching and merges them into search and cart restrictions. The four peanut reproductions are part of the challenge suite. A separate test covers all seven labels, an intervening clear and a cart view.

During the first Qwen run, sample 1 had eligible dishes but ended after a single model call and no preview. The equivalent rules-only request passed. The model could narrow this search by supplying an inferred cuisine, even though the user requested spice, timing, price and dietary limits only. Inferred cuisine now affects ranking within the eligible set. A regression test supplies a nonexistent cuisine and checks that a valid dish is still found. It also checks that a user's explicit cuisine survives the same model output. See the [first run](reports/qwen-before-ranking.json) and [rerun](reports/llm-qwen.json).

## Stage 13 conversation checks

The [49 scenarios](blind-cases.ts) contain 120 messages. Some turns reuse routine commands such as “yes” and “view cart”. The new part is the conversation sequence and its expected outcome. I wrote the scenarios and scoring code before testing either planner. The first run was blind to the outcomes. Once I had seen the failures, the same suite became a regression test. Its result cannot predict performance on the organizer's hidden cases.

Each conversation uses a new Bengaluru account with a ₹1,000 profile budget, a non-vegetarian diet and no saved allergies. The [runner](blind.ts) uses an in-memory database per category and local HTTP requests. It sends the previous turn ID on follow-ups, then independently reads the user's basket and order history. Each conversation passes only when every turn passes. A wrong quantity, unrequested order, mismatched offer or unexpected basket edit can fail a case. Where specified, the checks also verify response states, language, menu labels, spice and hard price limits. The checks do not score naturalness or every statement in the reply.

| Mode | First run | After fixes | Passing turns before → after | Model calls before → after |
| --- | ---: | ---: | ---: | ---: |
| Rules | [34/49](reports/blind-rules-before.json) | [48/49](reports/blind-rules.json) | 98 → 119 | 0 → 0 |
| Local Qwen | [34/49](reports/blind-qwen-before.json) | [48/49](reports/blind-qwen.json) | 98 → 119 | 119 → 121 |

The reports contain a shared fingerprint of the case definitions and runner, with normalized line endings. The fingerprint allows comparisons across application revisions. A single conversation can account for multiple failed turns. For instance, a missed offer affects both acceptance and checkout.

The initial results exposed a shared problem before model selection. The parser missed some reaction descriptions when an adverb separated the verb and ingredient. It also treated some price enquiries and reported preferences as orders. The changes preserve unresolved warnings, route price questions to suggestions, and handle more ways to specify quantities, remove a unique dish and reject a substitute. Model weights were unchanged.

The remaining Stage 13 failure in both modes asks to double an existing idli line and add one medu vada in one message. The agent asks which action to take first and leaves the cart unchanged. The test still requires both edits and a fresh preview. Stage 14 handles this in a single cart transaction.

## Stage 14 combined cart edits

The same [case definitions](blind-cases.ts) and [runner](blind.ts) were used again. I compared the suite fingerprint and all prompt sequences against Stage 13. The [rules replay](reports/stage14-rules.json) and [local Qwen replay](reports/stage14-qwen.json) each passed 49/49 conversations and 120/120 turns. Qwen recorded 121 model calls across the suite. The combined edit itself uses the shared controller and typed MCP tools.

For the previously failing conversation, the first idli cost ₹343. The edit returned two idlis plus one medu vada for ₹972. The trace showed `view_cart`, `get_menu`, `edit_cart` and `preview_order`. No order was created. Additional automated tests cover failed additions, version races, invalidated approvals, overlapping edits, spending limits and the empty-cart case. The result measures known regression cases. The official sample is scored separately.

### Reproduce locally

After seeding the catalogue, run these commands in the project root. The second command requires the existing local Qwen setup described in the [main README](../README.md).

```powershell
npm.cmd run eval:blind
npm.cmd run eval:blind -- --qwen
```

New runs write `data/blind-rules.json` or `data/blind-qwen.json`. These files stay outside the release reports. Check the printed pass counts and each turn's `problems` list. A completed run can include failed cases. HTTP errors abort the run. The 40 official sample cases and earlier flexibility and stress suites have their own results.

## Stage 16 conversation stress test

The [case list](stage16-cases.ts) and [scorer](stage16.ts) were fixed before either run. These are developer-written scenarios. No complete conversation repeats a Stage 13 script. Common follow-ups recur, giving 264 distinct normalized messages across 524 turns. The first-run reports have the same suite fingerprint and the same failures on every turn.

| First run | Conversations | Turns | Cases flagged for review | Cases calling a model | Model calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Rules](reports/stage16-rules.json) | 176/216 | 479/524 | 20 | 0 | 0 |
| [Local Qwen enabled](reports/stage16-qwen.json) | 176/216 | 479/524 | 20 | 96 | 239 |

Each conversation starts with a new Bengaluru user, a ₹1,000 budget, non-vegetarian diet and no saved allergies. Some cases start with specified menu items already in the cart. Orders are simulated through chat. The runner uses the local HTTP app, an in-memory database and a controlled clock for expiry and day changes. It reads the stored basket and order history after each message.

| Group | Passed in each mode | Flagged cases in each mode |
| --- | ---: | ---: |
| Everyday wording | 16/18 | 0 |
| Questions and browsing | 8/18 | 9 |
| Mixed languages | 16/18 | 0 |
| Reaction recognition | 13/18 | 5 |
| Combined constraints | 15/18 | 0 |
| Contradictions | 12/18 | 6 |
| Multi-item edits | 17/18 | 0 |
| Cart references | 14/18 | 0 |
| Earlier suggestions | 13/18 | 0 |
| Approval boundaries | 18/18 | 0 |
| Order lifecycle | 17/18 | 0 |
| Recall and isolation | 17/18 | 0 |

### Interpreting failures

A conversation passes only when every turn meets its specified checks. A flag calls for review. A single missed warning can cause several later failures. All 20 flagged cases included an unexpected basket change. The other 20 failed conversations include state, quantity, suggestion and reference errors. For example, “Too late” correctly refused a late cancellation but returned `tracking` where the test expected `blocked`. Its score remains a failure. Some browsing checks only require an unchanged basket and order history, so a pass alone cannot establish answer quality.

1. **Reaction warnings** need priority. In “Hidden trigger”, an existing ₹286 basket became ₹629 after “Order one dosa please, tahini makes my throat tight”. The next “Yes” placed the simulated order. The scorer labels this an unrequested checkout because the reaction should have stopped the flow. There was an explicit yes, so this is a missed warning before confirmation. Four other reaction scenarios also added food. The excluded ingredients in the tests are checks against menu labels, not diagnoses.
2. **Browsing** changed the cart in nine cases, including a price question and a request to see something sweet without ordering.
3. **Conflicting requirements** led to six cart changes, including a request for 1.5 plates that became five. Ask for clarification before any edit when quantity or constraints are invalid.

The two modes share the controller and safety rules. The Qwen-enabled run called the model on 114 turns across 96 cases. No model errors were recorded. Identical scores here do not predict performance on independent hidden tests. Keep the first-run files intact when fixing failures and report any replay separately.

### Running Stage 16 locally

Use the seeded catalogue. The Qwen command requires the existing [local model setup](../README.md#choosing-an-agent). No cloud key is needed.

```powershell
npm.cmd run eval:stress -- --check
npm.cmd run eval:stress
npm.cmd run eval:stress -- --qwen
```

The first command checks suite integrity and synthetic scoring examples without running chat. Each full run overwrites the selected mode’s progress file in `data/stage16-<mode>.jsonl` and writes `data/stage16-<mode>.json` on completion. Check the console summary and final JSON, since a completed evaluation can contain failed cases. Inspect the earliest turn with `flags` or `issues` in each failed conversation. A tool name ending in `!` indicates a failed tool call. The packaged reports and the original 40-intent evaluation remain separate.

## Stage 17 reaction and checkout replay

The [rules replay](reports/stage17-rules.json) and [local Qwen replay](reports/stage17-qwen.json) used the same [prompts](stage16-cases.ts), [scorer](stage16.ts), profiles and clock as Stage 16. The suite fingerprint was checked against both original reports. All orders in these tests are simulated.

| Check | Stage 16 per mode | Stage 17 per mode |
| --- | ---: | ---: |
| Conversations passed | 176/216 | 181/216 |
| Turns passed | 479/524 | 489/524 |
| Reaction cases passed | 13/18 | 18/18 |
| Cases flagged for review | 20 | 15 |
| Checkouts that should have been blocked | 1 | 0 |

Both modes recovered the same five conversations without losing a previous pass. The Qwen replay recorded 221 calls across 91 conversations. The reaction group used no model calls. This improvement comes from shared code that runs before planning. No model weights changed.

### What changed

- The [local parser](../src/agent/intent.ts) checks who experienced a symptom, how it was described, and whether the report came before or after the meal description. It handles reports about relatives and friends. It treats a reaction to a whole dish as unresolved even if one word in the dish name matches an ingredient label.
- The existing controller cancels pending approval and records unverified reactions in the session. [Follow-up handling](../src/agent/conversation.ts) now skips cloud interpretation while the warning remains unresolved. The service also rejects direct attempts to use a retired checkout ID.
- In the “Hidden trigger” replay, a ₹286 basket stayed at ₹286 after the warning. “Yes” found no pending approval. A new preview was blocked and the order list stayed empty. The original run added another dosa and placed a simulated ₹629 order.
- The new [parser checks](../tests/allergens.test.ts) exercise ordinary phrases and 30 combinations of prepared dishes and symptoms. [Chat tests](../tests/chat.test.ts) check the stored basket, model calls and HTTP approval. The [browser test](../e2e/web.spec.ts) checks that the checkout button disappears and a later “Yes” leaves order history empty.

These are regression results on cases reviewed during development. Pattern matching can miss unfamiliar phrasing. There are 35 failed conversations in each replay. Nine browsing cases and six conflicting requests still trigger unexpected cart changes. The other 20 include quantity, reference and response-state mismatches. A menu label cannot establish medical safety.

To repeat the comparison, use the [Stage 16 commands](#running-stage-16-locally). The runner still writes `data/stage16-*.json` because the underlying suite is unchanged. Store each replay separately to preserve previous results.

## Stages 18 and 19 browsing and order limits

Each replay used the [Stage 16 scenarios](stage16-cases.ts) and [unchanged scorer](stage16.ts). All three results use the same suite fingerprint, clock, profile and starting carts. The intermediate build was tested with rules. Both planners were tested after the two changes were integrated.

| Build | Passed conversations | Passed turns | Browsing | Contradictions | Flagged cases |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stage 17 [rules](reports/stage17-rules.json) and [Qwen](reports/stage17-qwen.json) | 181/216 | 489/524 | 8/18 | 12/18 | 15 |
| Stage 18 [rules](reports/stage18-rules.json) | 191/216 | 499/524 | 18/18 | 12/18 | 6 |
| Stage 19 [rules](reports/stage19-rules.json) | 197/216 | 505/524 | 18/18 | 18/18 | 0 |
| Stage 19 [local Qwen enabled](reports/stage19-qwen.json) | 197/216 | 505/524 | 18/18 | 18/18 | 0 |

### Stage 18

The [browsing classifier](../src/agent/browsing.ts) distinguishes requests for a price or availability from instructions, deferrals and requests to buy. Recognized lookups bypass the planner and cart edit paths. They use the existing menu search and user limits to suggest a dish. The [offer handler](../src/agent/offers.ts) can quote the same item and count again. Previously, nine browsing cases changed the stored basket and one follow-up lost the suggested dish. All ten recovered.

### Stage 19

The [request checks](../src/agent/intent.ts) examine the original message before a minus sign or decimal point can be lost in an edit. They distinguish currency and rating decimals from fractional item counts and recognize short delivery times in words. Contradictory heat instructions and invalid counts trigger a clarification. The existing catalogue filters check whether a promised delivery time is possible. Six more cases recovered.

The [controller](../src/agent/conversation.ts) retires pending approval when the user sends a new message. [Chat tests](../tests/chat.test.ts) exercise a planner that tries to add food, an active removal prompt, an existing preview and invalid compound edits. The [browser test](../e2e/web.spec.ts) follows a price enquiry through acceptance, a fractional edit and a stale “Yes”. An order must never appear in that flow.

### How to interpret these results

Both modes recovered the same 16 cases without losing a previous pass. The Qwen-enabled replay recorded 186 model calls across 77 cases. We changed shared application code and kept the model weights unchanged. The earlier 49-case rules replay passed 49/49. The separate flexibility replay stayed at 115/116 with no failed guard checks. “Something chocolatey after lunch?” still returned a blocked response.

These scores measure regressions on known scripts. Some questions only require the cart and orders to stay unchanged. A pass can still mean the response was unhelpful. The 19 failed conversations include quantity wording, mixed languages, cart edits, references to older suggestions and response labels. Zero flags describe this sample only. The original 40-intent evaluation and local package grade are separate.

Use the [Stage 16 commands](#running-stage-16-locally) to run the combined build again. The runner still writes `data/stage16-*.json`. The archived reports above are kept separately.

## Stage 20 conversation memory

Both [rules](reports/stage20-rules.json) and [local Qwen](reports/stage20-qwen.json) replayed the same [216 scenarios](stage16-cases.ts) and [checks](stage16.ts). The original reports remain available for comparison. The runner checked stored carts and order history after every message, including questions and declined requests.

| Check | Stage 19 per mode | Stage 20 per mode |
| --- | ---: | ---: |
| Passed conversations | 197/216 | 207/216 |
| Passed turns | 505/524 | 515/524 |
| Cart references | 14/18 | 18/18 |
| Earlier suggestions | 13/18 | 18/18 |
| Recall and isolation | 17/18 | 18/18 |
| Cases flagged for review | 0 | 0 |

An intermediate rules run reached 206/216 after the cart and suggestion changes. The extra recovery came from recognizing a request to repeat the last meal. No previous pass was lost. The Qwen-enabled run used 184 model calls across 76 conversations. These improvements came from shared application code. The model weights were unchanged.

### How reference resolution works

The [reference parser](../src/agent/references.ts) matches complete commands. The [conversation controller](../src/agent/conversation.ts) resolves the request against saved suggestions or the versioned basket. A question about an earlier offer reuses its stable number, portion count and menu ID. The menu and spending limits are checked again. If there are fewer or more than two suggestions, a request for the former or latter needs clarification.

A named position between two dishes requires unique matches with one intervening line. Keeping a range counts distinct lines, preserves quantities and uses one version-checked write. If the request would require more than six removals, the controller asks which items to remove and leaves the basket unchanged. A request for the previous meal uses the existing order history service and requires fresh approval.

The [chat tests](../tests/chat.test.ts) check stale versions, ambiguous names, conditional wording, undo and user isolation. The [browser test](../e2e/web.spec.ts) asks about the first suggestion and then selects the second. The older rules suites remained at 49/49 conversations and 115/116 flexibility prompts.

### Limits and reproduction

These are known regression tests. The nine remaining misses involve quantity wording, Tamil and Marathi requests, combined requirements, one multi-item edit and a cancellation state label. Zero flags in this suite do not establish that every future request will be interpreted correctly. The original 40-intent evaluation and local package grade are separate.

Use the [Stage 16 commands](#running-stage-16-locally) to replay the current build. The suite still writes `data/stage16-*.json` and leaves the packaged result files unchanged.

## Stages 21 and 22

We replayed the unchanged Stage 16 cases in [rules mode](reports/stage22-rules.json) and [local Qwen mode](reports/stage22-qwen.json). Both improved from 207 to **215 of 216 conversations** and from 515 to **523 of 524 turns**. Neither run flagged a case. The Qwen run made 192 calls across 79 conversations. Some requests are handled entirely in code.

Eight previously failing conversations passed after changes to spoken quantities, Tamil and Marathi phrasing, combined price and spice constraints, and multi-item edits. No previous pass was lost. The remaining case, **Too late**, expects `blocked`. Genie returns `tracking` with status `PREPARING` and explains that cancellation is unavailable. The chat regression test requires that response. The order stays active. We retained both expectations and count the mismatch as a failure.

## Stage 23 first run and replay

The [new suite](holdout.ts) contains 100 developer-authored conversations, 232 turns and 117 distinct messages. It uses templates, a fixed clock and a new Bengaluru profile for each conversation. The profile allows non-vegetarian dishes, has no initial exclusions and has a ₹1,000 budget. The suite checks actual basket and order changes. These results are separate from the 40-intent evaluation.

| Run | Rules | Local Qwen | Flagged cases per mode |
| --- | --- | --- | --- |
| First run | [99/100](reports/stage23-first-rules.json) | [99/100](reports/stage23-first-qwen.json) | 1 |
| Same cases after the fix | [100/100](reports/stage23-replay-rules.json) | [100/100](reports/stage23-replay-qwen.json) | 0 |

Both first runs missed the deadline in **Order three masala dosas within a minute**. A ₹816 preview changed the cart. No order was placed. The parser now treats “a minute” and “a min” as one minute. Additional [chat tests](../tests/chat.test.ts) cover other dishes and phrasing. Qwen made 133 calls initially and 132 on replay. The replay measures the regression fix on known cases. It does not estimate success on unseen users.

### Run the checks locally

Use Node and the seeded catalogue as described in the [project README](../README.md). The Qwen commands also require the local model setup. Run the two model evaluations separately.

```powershell
npm.cmd run eval:stress
npm.cmd run eval:stress -- --qwen
npm.cmd run eval:holdout -- --check
npm.cmd run eval:holdout
npm.cmd run eval:holdout -- --qwen
```

The check prints the conversation digest and counts. Results go to `data/stage16-*.json` and `data/holdout-*.json`. The original reports stay in `eval/reports/`.
