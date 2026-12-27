# Trying Twiggy Genie

Follow the [local setup](README.md#run-locally) and open [the app](http://127.0.0.1:3000). These examples use the rules planner, the Bengaluru catalogue and the default vegetarian profile. Clear the cart and select **New chat** between examples. A new chat alone keeps the cart.

The prices below use the supplied menu. Changing the delivery pin can change which restaurant comes first.

## Change an order before checkout

| Send | Expected result |
| --- | --- |
| Get me paneer | A ₹409 preview |
| Swap the paneer for something less spicy | A milder option from the same restaurant for ₹272 |
| Make it two | Two portions for ₹544 |
| Yes | A request for a second approval because ₹544 exceeds the ₹500 profile budget |
| Yes | One simulated order in **My orders** |

Try **Cancel my order** straight away and confirm the cancellation. Once preparation starts, the order stays active. To watch delivery instead, open **My orders → View delivery map** and wait for status changes.

## Change two items together

1. Send “Order idli from Chaat Hub 1”.
2. Send “Make the idli two and add one medu vada”. Expand the tool trace. A single `edit_cart` call applies both changes. The preview totals ₹972.
3. Send “Double the idli and add a dessert”. This menu has no matching dessert. Open the cart to check that the idli quantity stayed at two and the total stayed at ₹972.

## Ask about a previous suggestion

Send “Suggest a dosa” and then “What else?”. Ask “Show me the first option” and compare its label with the original suggestion. Now send “Give me the second option you showed earlier”. The preview should contain option 2 even though option 1 appeared more recently. The cart still needs approval.

## Find out why a search returned nothing

1. Ask “Suggest something sweet under ₹199”. In **Memory**, the chat limit reads ₹198.
2. Send “I am allergic to milk” and then “I am allergic to peanut also”. Ask for “sweet” again. The open dessert menus have no match after both exclusions.
3. Ask “Mere ko kuch spicy khana hai rice item”. The cheapest matching spicy rice costs ₹228. The original price limit still applies.
4. Open **Memory**, enter **300** and select **Set limit**. Reopen **Memory** and select **Find matching options**. Check that the suggestion is rice, both exclusions remain and the cart is empty.

The minimum matching price tells you what budget would make at least one dish eligible. Recommendations also consider other factors, so the top suggestion can cost more than that minimum.

## Share a cart

1. In the host window, ask for “Order idli from Chaat Hub 1”. Open **Cart → Invite friends**. Copy the private invitation link.
2. Open the link in a separate browser session. Set a nickname and a ₹350 personal limit. Add one regular Idli Sambar for ₹286 and select **I’m ready**.
3. Return to the host window. Open **Group breakdown**. The host’s ₹343 and the guest’s ₹286 total ₹629. An equal split assigns ₹315 to one person and ₹314 to the other.
4. The earlier preview is now stale. Pause guest edits and request a fresh preview. Only the host can complete checkout. The split is for reference and no payment takes place.

For a guest on another device, both devices need access to the same server. A link that starts with `127.0.0.1` works only on the host computer.

## Change languages mid-order

Start in **Auto** and send “naaku 2 dosa 600 lopu pallilu lekunda kavali”. Check the two portions, ₹600 limit and peanut exclusion. Then send “ಇದನ್ನು ಒಂದು ಮಾಡಿ” to change the quantity to one. “हाँ?” is a question and leaves checkout pending a fresh review. Ask for a new preview before approving.

If speech is available, select a language, tap the microphone and review the transcript before sending. Select **Listen** to hear the latest response. Available voices depend on the device.

## Compare the browser and an MCP client

With the server running, use the [Inspector commands](README.md#try-an-order-with-mcp-inspector) in another terminal. The evaluation token creates a separate test user. Its cart starts empty even when the browser already has an order in progress.

Run `npm run smoke` for an automated check of tool discovery and stale preview rejection. The [evaluation report](README.md#conversation-evaluation) covers the full sample, including catalogue gaps.
