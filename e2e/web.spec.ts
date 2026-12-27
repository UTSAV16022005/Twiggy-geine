import { expect, test, type Page } from "@playwright/test";
const button = (p: Page, name: string | RegExp) =>
  p.getByRole("button", { name, exact: typeof name === "string" });
const say = async (p: Page, message: string) => {
  await p.getByLabel("Message Genie").fill(message);
  await button(p, "Send message").click();
};
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "What are you craving?" }),
  ).toBeVisible();
});
test("guest can browse, edit the cart, approve a high total twice, and cancel", async ({
  page,
}) => {
  await expect(page.locator(".foodcard")).toHaveCount(4);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await button(page, /Details for Paneer Butter Masala/).click();
  await expect(page.getByText("Listed allergens")).toBeVisible();
  await button(page, /Add to cart ·/).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByText("Your cart")).toBeVisible();
  await button(page, "Increase quantity").click();
  await expect(drawer.locator(".step b")).toHaveText("2");
  await button(page, "Review with Genie").click();
  await button(page, /Place order ·/).click();
  await expect(button(page, /Confirm again/)).toBeEnabled();
  await button(page, "My orders").click();
  await expect(page.getByText("No orders yet")).toBeVisible();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Ask Genie" })
    .click();
  await button(page, /Confirm again/).click();
  await expect(page.locator(".orderCard .status")).toHaveText("Placed");
  await button(page, "My orders").click();
  await button(page, "Cancel order").click();
  await button(page, "Yes, cancel order").click();
  await expect(page.locator(".orderCard .status")).toHaveText("Cancelled");
  await page.reload();
  await button(page, "My orders").click();
  await expect(page.locator(".orderCard .status")).toHaveText("Cancelled");
});
test("recommendation, trace, multi-turn edits and fresh chat", async ({
  page,
}) => {
  await button(page, /Something spicy/).click();
  await button(page, "Add to cart").click();
  await expect(button(page, /Place order/)).toBeEnabled();
  await page.locator("summary").last().click();
  await expect(page.getByText("preview_order")).toBeVisible();
  await say(page, "make it two");
  await expect(page.locator(".summary").last()).toContainText("2 ×");
  await button(page, "No thanks").click();
  await expect(
    page.getByText("Stopped. Your cart is unchanged."),
  ).toBeVisible();
  await button(page, "New chat").click();
  await expect(page.locator(".welcome")).toBeVisible();
  await button(page, /Cart, 2 items/).click();
  await button(page, "Decrease quantity").click();
  await expect(page.locator(".step b")).toHaveText("1");
  await button(page, "Decrease quantity").click();
  await expect(page.getByText("Your cart is empty")).toBeVisible();
});
test("cheaper recommendations and past dishes need separate confirmation", async ({
  page,
}) => {
  await say(page, "suggest paneer under ₹500");
  await expect(button(page, "Something cheaper")).toBeEnabled();
  const amount = async () =>
    Number(
      (await page.locator(".offer span").last().innerText()).replace(
        /[^0-9]/g,
        "",
      ),
    );
  const first = await amount();
  await button(page, "Something cheaper").click();
  await expect(page.locator(".offer")).toHaveCount(2);
  expect(await amount()).toBeLessThan(first);
  const name = await page.locator(".offer b").last().innerText();
  await button(page, "Add to cart").click();
  await button(page, /Place order ·/).click();
  await expect(page.locator(".orderCard .status")).toHaveText("Placed");
  await button(page, "New chat").click();
  await expect(page.locator(".welcome")).toBeVisible();
  await say(page, "my usual");
  await expect(page.locator(".offer b")).toHaveText(name);
  await expect(button(page, "Add to cart")).toBeEnabled();
  await expect(button(page, /Place order ·/)).toHaveCount(0);
});
test("an invited friend adds a dish and the host must preview the revised cart", async ({
  page,
}) => {
  await say(page, "order idli from Chaat Hub 1");
  await expect(button(page, /Place order ·/)).toBeEnabled();
  await button(page, /Cart, 1 items/).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Invite friends" }).click();
  const url = await dialog.getByLabel("Group invitation").inputValue();
  expect(url).toContain("/#join=");
  await dialog.getByRole("button", { name: "Close" }).click();
  const guest = await page.context().newPage();
  await guest.goto(url);
  await expect(
    guest.getByRole("heading", { name: "Chaat Hub 1" }),
  ).toBeVisible();
  await expect(button(guest, /Place order/)).toHaveCount(0);
  await button(guest, /Add .* to group/)
    .first()
    .click();
  await expect(guest.getByRole("status")).toContainText("Added");
  await page.bringToFront();
  await expect(button(page, /Cart, 2 items/)).toBeVisible();
  await expect(button(page, /Place order ·/)).toHaveCount(0);
  await button(page, /Cart changed/).click();
  await expect(button(page, /Place order ·/)).toBeEnabled();
  await button(page, /Cart, 2 items/).click();
  await dialog.getByRole("button", { name: "Stop sharing" }).click();
  await expect(
    dialog.getByRole("button", { name: "Invite friends" }),
  ).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole("status")).toContainText(
    "expired or was closed",
  );
  await guest.close();
});
test("preview displays restrictions and retires the approval button after five minutes", async ({
  page,
}) => {
  await page.clock.install();
  await say(
    page,
    "Order something spicy under ₹300 in 30 minutes, vegetarian, no peanuts",
  );
  const receipt = page.locator(".summary").last();
  await expect(receipt.locator(".receiptHead")).toContainText(/min/);
  await expect(receipt).toContainText("Vegetarian");
  await expect(receipt).toContainText("Excluded peanut");
  await expect(receipt).toContainText("left of ₹299");
  await expect(receipt).toContainText(/Spice [45]\/5/);
  await expect(button(page, /Place order ·/)).toBeEnabled();
  await page.clock.fastForward(305000);
  await expect(button(page, /Preview expired/)).toBeVisible();
  await expect(button(page, /Place order ·/)).toHaveCount(0);
  await button(page, "My orders").click();
  await expect(page.getByText("No orders yet")).toBeVisible();
});
test("a capped group menu explains why there are no eligible additions", async ({
  page,
}) => {
  await say(page, "Order Mysore Masala Dosa from Chaat Hub 1 under ₹350");
  await expect(button(page, /Place order ·/)).toBeEnabled();
  await button(page, /Cart, 1 items/).click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("button", { name: "Invite friends" }).click();
  const guest = await page.context().newPage();
  await guest.goto(await modal.getByLabel("Group invitation").inputValue());
  await expect(guest.getByText("No more dishes fit")).toBeVisible();
  await expect(button(guest, /Add .* to group/)).toHaveCount(0);
  await expect(button(guest, "Refresh menu")).toBeEnabled();
  await guest.close();
});
test("speech fills the editor for review and replies can be read and stopped", async ({
  page,
}) => {
  await page.addInitScript(() => {
    class Recognition {
      onresult?: (e: unknown) => void;
      onend?: () => void;
      start() {
        this.onresult?.({
          results: [[{ transcript: "Kuch meetha dikhao, 300 se kam" }]],
        });
        this.onend?.();
      }
      stop() {}
    }
    Object.defineProperty(window, "SpeechRecognition", { value: Recognition });
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speak: (s: SpeechSynthesisUtterance) => {
          document.body.dataset.spoken = s.text;
        },
        cancel: () => {
          delete document.body.dataset.spoken;
        },
      },
    });
  });
  await page.reload();
  await button(page, "Voice input").click();
  await expect(page.getByLabel("Message Genie")).toHaveValue(
    "Kuch meetha dikhao, 300 se kam",
  );
  await expect(page.locator(".exchange")).toHaveCount(0);
  await button(page, "Send message").click();
  await button(page, "Read reply aloud").click();
  await expect(page.locator("body")).toHaveAttribute("data-spoken", /rupees/);
  await button(page, "Stop reading").click();
  await expect(page.locator("body")).not.toHaveAttribute("data-spoken");
  await expect(button(page, "Add to cart")).toBeEnabled();
});
test("location, preferences, account registration, logout and login", async ({
  page,
}) => {
  const email = "guest-" + Date.now() + "@example.com";
  await button(page, "Bengaluru").click();
  await page.getByLabel("City").selectOption("Mumbai");
  await page.getByLabel("Delivery address").fill("Test address");
  await button(page, "Save changes").click();
  await expect(button(page, "Mumbai")).toBeVisible();
  await button(page, "Preferences").click();
  await page.getByRole("combobox", { name: "Diet" }).selectOption("jain");
  await button(page, "Peanut").click();
  await button(page, "Save changes").click();
  await expect(button(page, /Jain/)).toBeVisible();
  await button(page, "Account").click();
  await button(page, "Create account").click();
  const credentials = async () => {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("simple demo password");
  };
  await credentials();
  await button(page, "Create account").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button(page, "Account").click();
  await button(page, "Sign out").click();
  await expect(button(page, "Bengaluru")).toBeVisible();
  await button(page, "Account").click();
  await button(page, "Log in").click();
  await credentials();
  await button(page, "Log in").click();
  await expect(button(page, "Mumbai")).toBeVisible();
  await expect(button(page, /Jain/)).toBeVisible();
});
test("discovery filters dishes and selection goes into the matching cart", async ({
  page,
}) => {
  await button(page, "View all").click();
  await page.getByLabel("Search dishes or restaurants").fill("dosa");
  await page.getByLabel("Sort by").selectOption("Fastest");
  await page.locator(".dishRow").first().click();
  const name = await page.locator("dialog h2").innerText();
  await button(page, /Add to cart ·/).click();
  await expect(page.locator(".cartLine")).toContainText(name);
});

test("a chat-only allergy filters Explore without changing the account", async ({
  page,
}) => {
  const findRice = async () => {
    await button(page, "Explore").click();
    await page.getByLabel("Search dishes or restaurants").fill("lemon rice");
  };
  await findRice();
  await expect(page.locator(".dishRow").first()).toBeVisible();
  await button(page, "Ask Genie").click();
  await say(page, "I am allergic to peanuts");
  await expect(button(page, "New chat")).toBeEnabled();
  await findRice();
  await expect(page.getByText(/No matching dishes here/)).toBeVisible();
  await button(page, "Ask Genie").click();
  await button(page, "New chat").click();
  await expect(page.locator(".welcome")).toBeVisible();
  await findRice();
  await expect(page.locator(".dishRow").first()).toBeVisible();
});

test("chat language selection persists and localized approval buttons follow the live receipt", async ({
  page,
}) => {
  const picker = page.getByLabel("Chat language");
  await expect(picker).toHaveValue("auto");
  await picker.selectOption("te");
  await expect(page.getByLabel("Message Genie")).toHaveAttribute(
    "placeholder",
    /దోసె/,
  );
  await page.reload();
  await expect(picker).toHaveValue("te");
  await say(page, "Suggest a dosa");
  await button(page, "కార్ట్‌లో చేర్చండి").click();
  await expect(button(page, /ఆర్డర్ చేయండి/)).toBeEnabled();
  await expect(page.locator('.genieReply p[lang="te"]').last()).toContainText(
    "చిరునామా",
  );
  await button(page, "వద్దు").click();
  await expect(page.locator(".genieReply").last()).toContainText("ఆపేశాను");
  await picker.selectOption("auto");
  await say(page, "कार्ट दिखाओ");
  await expect(page.locator('.genieReply p[lang="hi"]').last()).toContainText(
    "कुल",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("selected Tamil voice fills the editor first and speech output uses the reply locale", async ({
  page,
}) => {
  await page.addInitScript(() => {
    class Recognition {
      lang = "";
      onresult?: (event: unknown) => void;
      onend?: () => void;
      start() {
        document.body.dataset.locale = this.lang;
        this.onresult?.({
          results: [[{ transcript: "எனக்கு ஒரு தோசை வேண்டும்" }]],
        });
        this.onend?.();
      }
      stop() {}
    }
    Object.defineProperty(window, "SpeechRecognition", { value: Recognition });
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speak: (speech: SpeechSynthesisUtterance) => {
          document.body.dataset.read = speech.lang + " " + speech.text;
        },
        cancel: () => {},
      },
    });
  });
  await page.reload();
  await page.getByLabel("Chat language").selectOption("ta");
  await button(page, "Voice input").click();
  await expect(page.locator("body")).toHaveAttribute("data-locale", "ta-IN");
  await expect(page.getByLabel("Message Genie")).toHaveValue(/தோசை/);
  await expect(page.locator(".exchange")).toHaveCount(0);
  await button(page, "Send message").click();
  await button(page, "Read reply aloud").click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-read",
    /ta-IN .*ரூபாய்/,
  );
});

test("restaurant map groups pins, follows filters and opens a real menu without remote tiles", async ({
  page,
}) => {
  const remote: string[] = [];
  page.on("request", (req) => {
    if (
      /^https?:/.test(req.url()) &&
      new URL(req.url()).origin !== new URL(page.url()).origin
    )
      remote.push(req.url());
  });
  await button(page, "Explore").click();
  await button(page, "Map").click();
  const map = page.getByRole("region", { name: "Bengaluru map" });
  await expect(map.locator(".geo-main")).toBeAttached();
  await expect(map.locator(".geoHome")).toHaveCSS("height", "30px");
  await expect(map.locator(".leaflet-control-attribution")).toContainText(
    "OpenStreetMap",
  );
  const cluster = map.locator(".cluster").first();
  await expect(cluster).toBeVisible();
  await cluster.click();
  await button(page, "Recenter map").click();
  await page.getByLabel("Search dishes or restaurants").fill("dosa");
  await page.getByLabel("Sort by").selectOption("Fastest");
  await expect(page.locator(".mapChoice").first()).toBeVisible();
  const marker = map.locator(".geoPin.restaurant").first();
  await expect(marker).toBeVisible();
  const name = await marker.getAttribute("aria-label");
  await marker.click();
  await expect(page.locator(".railHeading h3")).toHaveText(name!);
  await expect(page.locator(".mapChoice").first()).toContainText(/dosa/i);
  await page.locator(".mapChoice").first().click();
  await button(page, /Add to cart ·/).click();
  await expect(page.locator(".cartLine")).toContainText(/dosa/i);
  expect(remote).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("delivery pin can be tapped, searched, saved and cleared on a city change", async ({
  page,
}) => {
  await button(page, "Bengaluru").click();
  await button(page, "Choose delivery pin").click();
  const picker = page.getByRole("dialog");
  await expect(picker.locator(".geoHome")).toBeVisible();
  await picker.locator(".atlas").click({ position: { x: 115, y: 65 } });
  await expect(picker.locator(".geoLegend")).toContainText("Delivery pin");
  await button(page, "Reset pin").click();
  await expect(picker.locator(".geoLegend")).toContainText("City reference");
  await page.getByLabel("Find a mapped area").fill("Jayanagar");
  await button(page, "Jayanagar").click();
  await page.getByLabel("Delivery address").fill("Test destination");
  await button(page, "Save changes").click();
  await expect(picker).toHaveCount(0);
  await page.reload();
  await button(page, "Bengaluru").click();
  await expect(picker.locator(".geoLegend")).toContainText("12.9293, 77.5824");
  await page.getByLabel("City").selectOption("Pune");
  await button(page, "Choose delivery pin").click();
  await expect(picker.locator(".geoLegend")).toContainText("City reference");
  await expect(page.getByRole("region", { name: "Pune map" })).toBeVisible();
  await expect(page.getByLabel("Delivery address")).toHaveValue("");
});

test("order map shows frozen endpoints and disappears on confirmed cancellation", async ({
  page,
}) => {
  await say(page, "order a dosa");
  await button(page, /Place order ·/).click();
  await button(page, "My orders").click();
  await button(page, "View delivery map").click();
  await expect(page.locator(".orderMap .geoPin.active")).toBeVisible();
  await expect(page.locator(".orderMap .geoHome")).toBeVisible();
  await expect(page.locator(".orderMap")).toContainText("Simulated delivery");
  await button(page, "Cancel order").click();
  await button(page, "Yes, cancel order").click();
  await expect(page.locator(".orderCard .status").first()).toHaveText(
    "Cancelled",
  );
  await button(page, "My orders").click();
  await expect(button(page, "View delivery map")).toHaveCount(0);
});

async function inviteFriend(page: Page) {
  await say(page, "order idli from Chaat Hub 1");
  await expect(button(page, /Place order ·/)).toBeEnabled();
  await button(page, /Cart, 1 items/).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("button", { name: "Invite friends" }).click();
  const url = await drawer.getByLabel("Group invitation").inputValue();
  const guest = await page.context().newPage();
  await guest.goto(url);
  await expect(
    guest.getByRole("heading", { name: "Chaat Hub 1" }),
  ).toBeVisible();
  return { drawer, guest, url };
}
test("a named guest gets a private menu and the host can pause edits and review an exact split", async ({
  page,
}) => {
  const { drawer, guest } = await inviteFriend(page);
  await guest.getByLabel("Display name").fill("Asha");
  await guest.getByText("My food preferences").click();
  await guest.getByLabel("My limit").fill("350");
  await button(guest, "Peanut").click();
  await button(guest, "Apply preferences").click();
  await expect(guest.getByText(/1 excluded/)).toBeVisible();
  await expect(button(guest, /Add Lemon Rice/)).toHaveCount(0);
  await button(guest, "Add Idli Sambar to group").click();
  await expect(guest.locator(".myPortions")).toContainText("₹286");
  await expect(guest.locator(".myPortions")).toContainText("₹64 left");
  await button(guest, "I’m ready").click();
  await expect(button(guest, "Ready · Keep choosing")).toBeVisible();
  await guest.reload();
  await expect(guest.getByLabel("Display name")).toHaveValue("Asha");
  await expect(button(guest, "Ready · Keep choosing")).toBeVisible();
  await page.bringToFront();
  const bill = drawer.getByRole("region", { name: "Group breakdown" });
  await expect(bill).toContainText("Asha");
  await expect(bill).toContainText("1 of 1 guests ready");
  await expect(bill.locator("summary b")).toHaveText(["₹343", "₹286"]);
  await bill.getByRole("button", { name: "Split equally" }).click();
  await expect(bill.locator("summary b")).toHaveText(["₹315", "₹314"]);
  await drawer.getByRole("button", { name: "Pause edits" }).click();
  await expect(
    drawer.getByRole("button", { name: "Resume edits" }),
  ).toBeEnabled();
  await guest.reload();
  await expect(guest.getByText("Guest edits paused")).toBeVisible();
  await expect(button(guest, /Remove one/)).toBeDisabled();
  await expect(button(guest, /Add .* to group/)).toHaveCount(0);
  await guest.close();
  await drawer.getByRole("button", { name: "Review with Genie" }).click();
  await button(page, /Place order ·/).click();
  await button(page, /Confirm again/).click();
  await expect(page.locator(".orderCard .status")).toHaveText("Placed");
  await page.reload();
  await button(page, "My orders").click();
  await expect(page.locator(".orderCard .splitSheet")).toContainText("Asha");
  await expect(page.locator(".orderCard summary b")).toHaveText([
    "₹343",
    "₹286",
  ]);
});
test("separate guest tabs can order the same dish, edit their own share and update readiness", async ({
  page,
}) => {
  const { drawer, guest, url } = await inviteFriend(page);
  const add = "Add Mysore Masala Dosa to group";
  await guest.getByLabel("Display name").fill("Riya");
  await button(guest, add).click();
  await expect(guest.getByRole("status")).toContainText("Added");
  const second = await page.context().newPage();
  await second.goto(url);
  await expect(second.locator(".myPortions")).toContainText("₹0");
  await expect(button(second, /Remove one/)).toHaveCount(0);
  await second.getByLabel("Display name").fill("Dev");
  await second.getByLabel("Search group dishes").fill("mysore");
  await button(second, add).click();
  await expect(second.getByRole("status")).toContainText("Added");
  await button(second, "I’m ready").click();
  await expect(button(second, "Ready · Keep choosing")).toBeVisible();
  await button(second, add).click();
  await expect(button(second, "I’m ready")).toBeEnabled();
  await expect(second.locator(".myPortions")).toContainText("₹686");
  await button(second, "Remove one Mysore Masala Dosa").click();
  await expect(second.locator(".myPortions")).toContainText("₹343");
  await guest.reload();
  await expect(guest.locator(".myPortions")).toContainText("₹343");
  await expect(guest.getByText("Dev", { exact: true })).toHaveCount(0);
  expect(
    await guest.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.bringToFront();
  await expect(drawer.locator(".splitSheet summary b")).toHaveText([
    "₹343",
    "₹343",
    "₹343",
  ]);
  await guest.close();
  await second.close();
});
test("personalized picks work offline, fetch city weather on demand and recover from failure", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/api/weather", (route) => {
    expect(route.request().postDataJSON()).toEqual({});
    calls++;
    return calls === 1
      ? route.fulfill({
          json: {
            city: "Bengaluru",
            condition: "hot",
            temperature: 34,
            observed_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600000).toISOString(),
          },
        })
      : route.fulfill({ status: 503, json: { message: "Unavailable" } });
  });
  await button(page, "Personalize").click();
  await page.getByLabel("Meal for suggestions").selectOption("snack");
  await button(page, "Rainy").click();
  const panel = page.getByRole("region", { name: "Personalized picks" });
  await expect(panel.locator(".recChoice")).toHaveCount(4);
  await expect(panel).toContainText("savoury pick for rainy weather");
  await expect(button(page, "Use past orders")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await button(page, "Use past orders").click();
  await expect(button(page, "Use past orders")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(calls).toBe(0);
  await button(page, "Use city weather").click();
  await expect(panel).toContainText("Bengaluru · 34°C");
  await expect(panel).toContainText("refreshing pick for hot weather");
  await button(page, "Refresh weather").click();
  await expect(panel).toContainText("City weather unavailable");
  await expect(panel.locator(".recChoice")).toHaveCount(4);
  await expect(button(page, "Any")).toHaveAttribute("aria-pressed", "true");
  expect(calls).toBe(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await panel.locator(".recChoice").first().click();
  await expect(page.getByText("Listed allergens")).toBeVisible();
  await expect(button(page, /Add to cart ·/)).toBeEnabled();
});
test("cart pairing and another option require acceptance and a fresh checkout", async ({
  page,
}) => {
  await say(page, "order idli from Chaat Hub 1 within 800");
  await expect(button(page, /Place order/)).toBeEnabled();
  await button(page, /Cart, 1 items/).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "What goes with this?" })
    .click();
  await expect(button(page, "Add to cart")).toBeEnabled();
  await expect(page.getByText(/Cart with this dish/)).toBeVisible();
  await button(page, "Another option").click();
  await expect(page.getByText(/Cart with this dish/)).toHaveCount(2);
  await expect(button(page, /Cart, 1 items/)).toBeVisible();
  await button(page, "Add to cart").click();
  await expect(button(page, /Cart, 2 items/)).toBeVisible();
  await expect(button(page, /Place order/)).toBeEnabled();
});
test("asking for something sweet shows a dessert and waits for acceptance", async ({
  page,
}) => {
  await say(page, "Something sweet under ₹250, no peanuts or tree nuts");
  await expect(button(page, "Add to cart")).toBeEnabled();
  await expect(
    page.getByText(/Gulab Jamun|Fruit Custard/i).first(),
  ).toBeVisible();
  await button(page, "Another option").click();
  await expect(page.getByText(/Gulab Jamun|Fruit Custard/i)).toHaveCount(2);
  await button(page, "Add to cart").click();
  await expect(button(page, /Place order/)).toBeEnabled();
  await expect(button(page, /Cart, 1 items/)).toBeVisible();
});

test("a vague budget request leads to a suggestion before the cart changes", async ({
  page,
}) => {
  await say(page, "I'm starving but broke");
  await expect(page.getByText(/most you want to spend/)).toBeVisible();
  await say(page, "300");
  await expect(button(page, "Add to cart")).toBeEnabled();
  await expect(button(page, /Place order/)).toHaveCount(0);
  await button(page, "Add to cart").click();
  await expect(button(page, /Place order/)).toBeEnabled();
});

test("a misspelled exclusion is enforced and an uncertain spelling waits for clarification", async ({
  page,
}) => {
  await say(page, "Order gulab jamun, no diary");
  await expect(page.getByText(/exclusion as dairy/i)).toBeVisible();
  await expect(button(page, /Place order/)).toHaveCount(0);
  await say(page, "Order masala dosa without soyy");
  await expect(page.getByText(/Did you mean to exclude soy/i)).toBeVisible();
  await say(page, "no soy");
  await expect(page.getByText(/exclude soy for this chat/i)).toBeVisible();
  await expect(button(page, /Place order/)).toHaveCount(0);
  await say(page, "Order masala dosa");
  await expect(button(page, /Place order/)).toBeEnabled();
});

test("a mild preference alone leaves checkout closed and respects the next dish", async ({
  page,
}) => {
  await say(page, "spicy nahi");
  await expect(page.getByText(/keep it mild/i)).toBeVisible();
  await expect(button(page, /Place order/)).toHaveCount(0);
  await say(page, "order pav bhaji");
  await expect(page.getByText(/find pav bhaji/i)).toBeVisible();
  await expect(button(page, /Place order/)).toHaveCount(0);
  await say(page, "order masala dosa");
  await expect(button(page, /Place order/)).toBeEnabled();
  await say(page, "How spicy is it?");
  await expect(page.getByText(/spice level [01] out of 5/i)).toBeVisible();
  await expect(button(page, /Place order/)).toHaveCount(0);
});

test("natural cancellation keeps the order active until an explicit yes", async ({
  page,
}) => {
  await say(page, "order a dosa");
  await button(page, /Place order ·/).click();
  const status = page.locator(".orderCard .status").first();
  await expect(status).toHaveText(/Placed|Accepted/);
  await say(page, "please cancel it");
  await expect(button(page, "Yes, cancel order")).toBeEnabled();
  await expect(page.locator(".exchange").last()).toContainText(
    /Cancel your ₹.*Order ID/i,
  );
  await expect(status).toHaveText(/Placed|Accepted/);
  await button(page, "No thanks").click();
  await expect(page.getByText("I left your order in place.")).toBeVisible();
  await expect(status).toHaveText(/Placed|Accepted/);
  await say(page, "Cancel my last order");
  await button(page, "Yes, cancel order").click();
  await expect(status).toHaveText("Cancelled");
  await expect(button(page, "Yes, cancel order")).toHaveCount(0);
});

test("substitute approval shows portion pricing and a separate checkout action", async ({
  page,
}) => {
  await say(page, "order 2 paneer tikka");
  const last = page.locator(".exchange").last();
  const card = last.locator(".offer");
  await expect(card).toContainText(/Alternative to paneer tikka/i);
  await expect(card.locator(".offerUnit")).toContainText(/2 × ₹/);
  const unit = Number(
    (await card.locator(".offerUnit").innerText())
      .split("₹")[1]
      .replaceAll(",", ""),
  );
  await expect(card.locator("strong")).toHaveText(
    "₹" + (2 * unit).toLocaleString("en-IN"),
  );
  const name = await card.locator("b").innerText();
  await expect(button(page, "Add alternative")).toBeEnabled();
  await expect(button(page, /Place order/)).toHaveCount(0);
  await say(page, "how much is it?");
  await expect(card.locator("b")).toHaveText(name);
  await button(page, "Add alternative").click();
  await expect(button(page, /Place order/)).toBeEnabled();
  await expect(last).toContainText(name);
  await expect(last).toContainText(/Alternative added to your cart/i);
  await expect(page.locator(".orderCard")).toHaveCount(0);
  await button(page, /Place order/).click();
  await expect(
    button(page, /Confirm again/).or(page.locator(".orderCard .status")),
  ).toBeVisible();
  if (await button(page, /Confirm again/).count())
    await button(page, /Confirm again/).click();
  await expect(page.locator(".orderCard .status").first()).toHaveText(
    /Placed|Accepted/,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("two changes yield one combined preview and no early checkout", async ({
  page,
}) => {
  await say(page, "Get me an idli from Chaat Hub 1");
  await expect(button(page, /Place order/)).toBeEnabled();
  await say(page, "Make the idli two and add one medu vada");
  const basket = page.locator(".summary").last();
  await expect(basket).toContainText("2 × Idli");
  await expect(basket).toContainText("1 × Medu Vada");
  await expect(button(page, /Cart, 3 items/)).toBeVisible();
  await page.locator("summary").last().click();
  await expect(page.getByText("edit_cart", { exact: true })).toBeVisible();
  await button(page, "My orders").click();
  await expect(page.getByText("No orders yet")).toBeVisible();
});

test("numbered offers can be recalled by position and a new chat forgets them", async ({
  page,
}) => {
  await say(page, "Suggest a dosa");
  await expect(page.locator(".offerLabel").last()).toHaveText("Option 1");
  await say(page, "What else?");
  await expect(page.locator(".offerLabel").last()).toHaveText("Option 2");
  const name = await page.locator(".offer b").last().innerText();
  await say(page, "Show me the first option");
  await expect(page.locator(".offer").last()).toContainText("Option 1");
  await say(page, "Give me the second option you showed earlier");
  await expect(page.locator(".summary").last()).toContainText(name);
  await expect(button(page, /Place order/)).toBeEnabled();
  await button(page, "New chat").click();
  await expect(page.locator(".welcome")).toBeVisible();
  await say(page, "Add option 2");
  await expect(
    page.getByText(/don’t have any numbered suggestions/),
  ).toBeVisible();
  await expect(button(page, /Place order/)).toHaveCount(0);
});
test("an ordinal removal and undo show the right quantities and require fresh approval", async ({
  page,
}) => {
  await say(page, "Get an idli from Chaat Hub 1");
  await expect(button(page, /Place order/)).toBeEnabled();
  await say(page, "Make the idli two and add one medu vada");
  await expect(button(page, /Cart, 3 items/)).toBeVisible();
  await say(page, "Keep everything except the last item");
  await expect(button(page, /Cart, 2 items/)).toBeVisible();
  await say(page, "Go back to my previous selection");
  await expect(button(page, /Cart, 3 items/)).toBeVisible();
  await expect(page.locator(".summary").last()).toContainText("1 × Medu Vada");
  await expect(button(page, /Place order/)).toBeEnabled();
  await button(page, "My orders").click();
  await expect(page.getByText("No orders yet")).toBeVisible();
});

test("a reaction during checkout removes approval and leaves the existing item untouched", async ({
  page,
}) => {
  await say(page, "Order a masala dosa");
  await expect(button(page, /Place order ·/)).toBeEnabled();
  await say(page, "Add another dosa, but that chutney made my throat tight");
  await expect(page.getByText(/verify the allergy or reaction/i)).toBeVisible();
  await expect(button(page, /Place order|Confirm again/)).toHaveCount(0);
  await say(page, "Yes");
  await expect(page.getByText(/no pending confirmation/i)).toBeVisible();
  await expect(button(page, /Cart, 1 items/)).toBeVisible();
  await button(page, "My orders").click();
  await expect(page.getByText("No orders yet")).toBeVisible();
});

test("a price quote stays read-only and a fractional edit retires checkout", async ({
  page,
}) => {
  await say(page, "If I ordered two dosas, how much would they cost?");
  await expect(page.locator(".offerUnit").last()).toContainText(/2 × ₹/);
  await expect(button(page, /Place order/)).toHaveCount(0);
  const dish = await page.locator(".offer b").last().innerText();
  await say(page, "How much will that cost?");
  await expect(page.locator(".offer")).toHaveCount(2);
  await expect(page.locator(".offer b").last()).toHaveText(dish);
  await button(page, "Add to cart").click();
  await expect(button(page, /Cart, 2 items/)).toBeVisible();
  await expect(button(page, /Place order/)).toBeEnabled();
  await say(page, "Change it to 1.5 portions");
  await expect(page.getByText(/whole number/i)).toBeVisible();
  await expect(button(page, /Place order|Confirm again/)).toHaveCount(0);
  await say(page, "Yes");
  await expect(page.getByText(/no pending confirmation/i)).toBeVisible();
  await expect(button(page, /Cart, 2 items/)).toBeVisible();
  await button(page, "My orders").click();
  await expect(page.getByText("No orders yet")).toBeVisible();
});

test("a price check about the former suggestion never changes which choice is latter", async ({
  page,
}) => {
  await say(page, "Suggest a dosa");
  await expect(page.locator(".offerLabel").last()).toHaveText("Option 1");
  const first = await page.locator(".offer b").last().innerText();
  await say(page, "Suggest an idli");
  await expect(page.locator(".offerLabel").last()).toHaveText("Option 2");
  const second = await page.locator(".offer b").last().innerText();
  expect(second).not.toEqual(first);
  await say(page, "How much is the former one?");
  await expect(page.locator(".offer")).toHaveCount(3);
  await expect(page.locator(".offer b").last()).toHaveText(first);
  await expect(page.locator(".offerLabel").last()).toHaveText("Option 1");
  await expect(button(page, /Place order/)).toHaveCount(0);
  await say(page, "I'll take the latter one");
  await expect(page.locator(".summary").last()).toContainText(second);
  await expect(page.locator(".summary").last()).not.toContainText(first);
  await expect(button(page, /Place order/)).toBeEnabled();
  await button(page, "My orders").click();
  await expect(page.getByText("No orders yet")).toBeVisible();
});

test("memory shows both allergy exclusions, diagnoses price separately and only retries on request", async ({
  page,
}) => {
  await say(page, "Suggest something under ₹199");
  const memory = page.getByRole("region", { name: "Chat memory" });
  await expect(memory).toContainText("₹198 limit");
  await say(page, "i am alergic to milk suggest me some sweeets");
  await expect(memory).toContainText("Excluding dairy");
  await say(page, "i am alegeric to peanut also");
  await expect(memory).toContainText("dairy, peanut");
  await say(page, "sweet");
  await expect(page.getByText(/Raising the price limit alone/)).toBeVisible();
  await say(page, "mere ko kush meetha khana hai under 199");
  await expect(page.getByText(/Raising the price limit alone/)).toHaveCount(2);
  await say(page, "mere ko kuch spicy khana hai rice item");
  await expect(page.getByText(/Matches start at ₹228/)).toBeVisible();
  await memory.getByRole("button", { name: /Memory/ }).click();
  await expect(memory).toContainText("dairy, peanut");
  await expect(memory).toContainText("rice");
  await page.getByLabel("New chat limit").fill("300");
  await button(page, "Set limit").click();
  await expect(memory).toContainText("₹300 limit");
  await memory.getByRole("button", { name: /Memory/ }).click();
  await button(page, "Find matching options").click();
  await expect(page.locator(".offer b").last()).toContainText(/rice/i);
  await expect(memory).toContainText("dairy, peanut");
  await expect(button(page, /Place order/)).toHaveCount(0);
  await button(page, "New chat").click();
  await expect(memory).toHaveCount(0);
});
