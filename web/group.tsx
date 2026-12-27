import { useState, useEffect, useRef } from "react";
import { UsersRound, Link2, Plus, RefreshCw, ShoppingBag } from "lucide-react";
import type { Commerce } from "../src/commerce";
import type { Contribution } from "../src/contracts";
import type { Filters } from "../src/groups";
import { diets, allergies, human, price } from "./api";
import { Diet, Photo } from "./food";

type Menu = ReturnType<typeof Commerce.group>;

export function Invite({
  url,
  paused,
  pause,
  until,
  change,
  busy,
}: {
  url: string;
  paused: boolean;
  pause: (value: boolean) => void;
  until?: string;
  change: (open: boolean) => void;
  busy: boolean;
}) {
  const [copy, label] = useState("Copy link");
  if (!until)
    return (
      <button
        className="outline wide"
        disabled={busy}
        onClick={() => change(true)}
      >
        <UsersRound size={17} />
        Invite friends
      </button>
    );
  return (
    <div className="invite">
      <b>
        <UsersRound size={17} /> Group order
      </b>
      <p>
        {paused
          ? "Guest edits are paused. Link expires at"
          : "Anyone with this link can add dishes until"}{" "}
        {new Date(until).toLocaleTimeString("en-IN", {
          hour: "numeric",
          minute: "2-digit",
        })}
        . Only you can check out.
      </p>
      {url && (
        <input
          aria-label="Group invitation"
          readOnly
          value={url}
          onFocus={(e) => e.target.select()}
        />
      )}
      <div className="actions">
        {url ? (
          <button
            className="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url);
                label("Copied");
              } catch {
                label("Select link above");
              }
            }}
          >
            <Link2 size={15} />
            {copy}
          </button>
        ) : (
          <button
            className="outline"
            disabled={busy}
            onClick={() => change(true)}
          >
            Replace link
          </button>
        )}
        <button
          className="outline"
          disabled={busy}
          onClick={() => pause(!paused)}
        >
          {paused ? "Resume edits" : "Pause edits"}
        </button>
        <button
          className="outline"
          disabled={busy}
          onClick={() => change(false)}
        >
          Stop sharing
        </button>
      </div>
    </div>
  );
}

// Allocate whole rupees deterministically, including the remainder.
export function Split({
  people,
  active,
}: {
  people: Contribution[];
  active: boolean;
}) {
  const [even, toggle] = useState(false);
  const total = people.reduce((sum, p) => sum + p.subtotal, 0);
  const guests = people.filter((p) => p.number !== 0);
  return (
    <section className="splitSheet" aria-label="Group breakdown">
      <div className="splitTitle">
        <b>Group breakdown</b>
        <button aria-pressed={even} onClick={() => toggle(!even)}>
          {even ? "By item" : "Split equally"}
        </button>
      </div>
      {active && (
        <small>
          {guests.filter((p) => p.ready).length} of {guests.length} guests ready
          · Host confirms
        </small>
      )}
      {people.map((p, i) => (
        <details key={p.number}>
          <summary>
            <span>
              {p.number === 0 ? "Host" : p.nickname || "Guest"}
              {p.number > 0 && <small> #{p.number}</small>}
            </span>
            {active && p.number > 0 && (
              <small className={p.ready ? "doneTag" : ""}>
                {p.ready ? "Ready" : "Choosing"}
              </small>
            )}
            <b>
              {price(
                even
                  ? Math.floor(total / people.length) +
                      Number(i < total % people.length)
                  : p.subtotal,
              )}
            </b>
          </summary>
          {p.items.map((item) => (
            <div className="splitLine" key={item.dish_id}>
              <span>
                {item.quantity} × {item.name}
              </span>
              <span>{price(item.subtotal)}</span>
            </div>
          ))}
        </details>
      ))}
      <small>
        {even
          ? "Equal estimate among people with portions. Extra rupees go to the first rows."
          : "By item · Expand a name to see portions."}{" "}
        No payments.
      </small>
    </section>
  );
}

type GuestSettings = { key: string; nickname: string; preferences: Filters };
function rememberGuest(invite: string, settings: GuestSettings) {
  try {
    sessionStorage.setItem(
      "twiggy.table." + invite.slice(-18),
      JSON.stringify(settings),
    );
  } catch {
    /* In-memory guest session still works. */
  }
}
function guestSettings(invite: string): GuestSettings {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem("twiggy.table." + invite.slice(-18)) ?? "null",
    );
    if (saved?.key && saved.preferences) return saved;
  } catch {
    /* Continue with a fresh guest. */
  }
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const settings: GuestSettings = {
    key,
    nickname: "",
    preferences: { diet: "nonveg", allergens: [] },
  };
  rememberGuest(invite, settings);
  return settings;
}
function FiltersPanel({
  settings,
  apply,
  busy,
}: {
  settings: GuestSettings;
  apply: (p: Filters) => void;
  busy: boolean;
}) {
  const [filters, set] = useState(settings.preferences);
  const ref = useRef<HTMLDetailsElement>(null);
  const p = settings.preferences;
  return (
    <details ref={ref} className="guestFilters">
      <summary>
        My food preferences{" "}
        <small>
          {diets[p.diet]}
          {p.allergens.length ? " · " + p.allergens.length + " excluded" : ""}
          {p.limit !== undefined ? " · " + price(p.limit) + " limit" : ""}
        </small>
      </summary>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          apply(filters);
          if (ref.current) ref.current.open = false;
        }}
      >
        <div className="guestInputs">
          <label>
            My diet
            <select
              value={filters.diet}
              onChange={(e) =>
                set({ ...filters, diet: e.target.value as Filters["diet"] })
              }
            >
              {Object.entries(diets).map(([key, name]) => (
                <option value={key} key={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            My limit (₹)
            <input
              type="number"
              min={0}
              max={10000000}
              step={1}
              placeholder="Optional"
              value={filters.limit ?? ""}
              onChange={(e) =>
                set({
                  ...filters,
                  limit:
                    e.target.value === "" ? undefined : Number(e.target.value),
                })
              }
            />
          </label>
        </div>
        <fieldset>
          <legend>Exclude from my dishes</legend>
          <div className="chips">
            {allergies.map((a) => {
              const chosen = filters.allergens.includes(a);
              return (
                <button
                  key={a}
                  type="button"
                  aria-pressed={chosen}
                  onClick={() =>
                    set({
                      ...filters,
                      allergens: chosen
                        ? filters.allergens.filter((b) => b !== a)
                        : [...filters.allergens, a],
                    })
                  }
                >
                  {human(a)}
                </button>
              );
            })}
          </div>
        </fieldset>
        <small>
          These settings filter only your choices. Check ingredient labels.
          Kitchen cross-contact information is unavailable.
        </small>
        <button className="outline" disabled={busy}>
          Apply preferences
        </button>
      </form>
    </details>
  );
}

type Action =
  | { action: "menu" }
  | { action: "add" | "remove"; dish_id: string; name: string }
  | { action: "ready"; ready: boolean };
export function Join({ invite }: { invite: string }) {
  const [settings, configure] = useState(() => guestSettings(invite));
  const [menu, show] = useState<Menu>();
  const [busy, setBusy] = useState(true);
  const [status, notify] = useState("Loading group menu…");
  const [query, search] = useState("");
  const serial = useRef(0);
  const manualRequest = useRef(false);
  function change(update: Partial<GuestSettings>) {
    const next = { ...settings, ...update };
    configure(next);
    rememberGuest(invite, next);
  }
  async function load(
    a: Action = { action: "menu" },
    quiet = false,
    prefs = settings.preferences,
  ) {
    // Background refreshes cannot supersede an explicit edit.
    if (quiet && manualRequest.current) return;
    const id = ++serial.current;
    if (!quiet) {
      manualRequest.current = true;
      setBusy(true);
    }
    const write = a.action !== "menu";
    const body = {
      preferences: prefs,
      ...(write ? { version: menu?.version, nickname: settings.nickname } : {}),
      ...("dish_id" in a ? { dish_id: a.dish_id } : {}),
      ...(a.action === "ready" ? { ready: a.ready } : {}),
    };
    try {
      const r = await fetch("/api/group/" + a.action, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-group-key": invite,
          "x-member-key": settings.key,
        },
        body: JSON.stringify(body),
      });
      const value = await r.json().catch(() => ({}));
      if (id !== serial.current) return;
      if (!r.ok) {
        if (r.status === 410) {
          show(undefined);
          notify(value.message);
          return;
        }
        if (
          write &&
          [
            "CART_CHANGED",
            "GROUP_PAUSED",
            "NOT_AVAILABLE",
            "TOTAL_LIMIT",
          ].includes(value.code)
        ) {
          await load({ action: "menu" }, false, prefs);
          if (id + 1 === serial.current)
            notify(
              "The group cart changed. Check the refreshed menu before trying again.",
            );
          return;
        }
        if (!quiet) {
          if (!write) show(undefined);
          notify(
            value.message ??
              value.issues?.[0]?.message ??
              "Unable to update this group. Try again shortly.",
          );
        }
        return;
      }
      show(value);
      if (a.action === "add") notify("Added " + a.name + " to the group cart.");
      else if (a.action === "remove") notify("Removed one " + a.name + ".");
      else if (a.action === "ready")
        notify(
          a.ready ? "The host can see you’re ready." : "You can keep choosing.",
        );
      else if (!quiet) notify("");
      else if (value.version !== menu?.version) notify("Group cart updated.");
    } catch {
      if (id === serial.current && !quiet)
        notify("Connection interrupted. Refresh before trying again.");
    } finally {
      if (id === serial.current && !quiet) {
        manualRequest.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void load();
    return () => {
      serial.current++;
    };
  }, [invite]);
  useEffect(() => {
    if (!menu || busy) return;
    const refresh = () => {
      if (!document.hidden) void load({ action: "menu" }, true);
    };
    const timer = setInterval(refresh, 12000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [menu, busy, settings]);
  const mine = menu?.mine;
  const choices = menu?.dishes.filter((d) => d.available) ?? [];
  const visible = choices.filter((d) =>
    d.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const limit = settings.preferences.limit;
  return (
    <main className="groupPage">
      <a className="brand row" href="/">
        <img src="/genie.svg" alt="" />
        Twiggy Genie
      </a>
      <section className="page">
        <div className="groupMeta">
          <span>
            <UsersRound size={17} />
            Group order
          </span>
          {menu && (
            <small>
              Until{" "}
              {new Date(menu.expires_at).toLocaleTimeString("en-IN", {
                hour: "numeric",
                minute: "2-digit",
              })}
            </small>
          )}
        </div>
        <h1>{menu?.restaurant ?? "Join a group"}</h1>
        <p role="status" className="groupStatus">
          {status}
        </p>
        {menu && (
          <>
            <p className="muted">
              Choose your portions. Only the host can place the order.
            </p>
            <div className="guestBoard">
              <div className="guestSettings">
                <label>
                  Display name
                  <input
                    value={settings.nickname}
                    maxLength={28}
                    placeholder="Optional nickname"
                    disabled={busy || menu.paused}
                    onChange={(e) => change({ nickname: e.target.value })}
                  />
                </label>
                <small>
                  Shared with the host on your next edit. Keep this tab to
                  manage your portions.
                </small>
                <FiltersPanel
                  settings={settings}
                  busy={busy}
                  apply={(preferences) => {
                    change({ preferences });
                    void load(
                      mine?.ready && !menu.paused
                        ? { action: "ready", ready: false }
                        : { action: "menu" },
                      false,
                      preferences,
                    );
                  }}
                />
              </div>
              <div className="myPortions">
                <div className="splitTitle">
                  <b>My portions</b>
                  <strong>{price(mine?.subtotal ?? 0)}</strong>
                </div>
                {limit !== undefined && (
                  <small>
                    {(mine?.subtotal ?? 0) > limit
                      ? "Above my limit"
                      : price(limit - (mine?.subtotal ?? 0)) +
                        " left of " +
                        price(limit)}
                  </small>
                )}
                {!mine ? (
                  <p>Add a dish below to start your share.</p>
                ) : (
                  <>
                    {mine.items.map((item) => (
                      <div key={item.dish_id} className="guestLine">
                        <span>
                          {item.quantity} × {item.name}
                        </span>
                        <b>{price(item.subtotal)}</b>
                        <button
                          className="outline"
                          disabled={busy || menu.paused}
                          aria-label={"Remove one " + item.name}
                          onClick={() =>
                            load({
                              action: "remove",
                              dish_id: item.dish_id,
                              name: item.name,
                            })
                          }
                        >
                          −
                        </button>
                      </div>
                    ))}
                    <button
                      className={mine.ready ? "outline wide" : "primary wide"}
                      aria-pressed={mine.ready}
                      disabled={
                        busy || menu.paused || (!mine.ready && menu.conflict)
                      }
                      onClick={() =>
                        load({ action: "ready", ready: !mine.ready })
                      }
                    >
                      {mine.ready ? "Ready · Keep choosing" : "I’m ready"}
                    </button>
                    <small>
                      Changing your portions resets your ready status.
                    </small>
                  </>
                )}
              </div>
            </div>
            {menu.paused || !choices.length ? (
              <div className="empty groupEmpty">
                <ShoppingBag size={26} />
                <h3>
                  {menu.paused
                    ? "Guest edits paused"
                    : menu.conflict
                      ? "Check your portions"
                      : "No more dishes fit"}
                </h3>
                <p>
                  {menu.paused
                    ? "The host is reviewing the cart."
                    : menu.conflict
                      ? "Your selections conflict with your current preferences. Remove conflicting portions or review your settings."
                      : "Check your preferences or ask the host to review the group limit."}
                </p>
                <button
                  className="outline"
                  disabled={busy}
                  onClick={() => load()}
                >
                  <RefreshCw size={15} />
                  Refresh menu
                </button>
              </div>
            ) : (
              <>
                <div className="menuTools">
                  <input
                    type="search"
                    placeholder="Find a dish"
                    aria-label="Search group dishes"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => load()}
                    aria-label="Refresh menu"
                  >
                    <RefreshCw size={16} /> Refresh
                  </button>
                </div>
                <small className="muted">
                  Review listed allergens. Kitchen cross-contact information is
                  unavailable.
                </small>
                {!visible.length && <p>No dishes match this search.</p>}
                <div className="list">
                  {visible.map((d) => (
                    <article key={d.id} className="row dishRow">
                      <Photo name={d.name} />
                      <div className="grow">
                        <b>{d.name}</b>
                        <small>
                          <Diet type={d.veg_type} />
                          {price(d.price)} · Spice {d.spice_level}/5
                        </small>
                        <small>
                          {d.allergens.length
                            ? "Contains " + d.allergens.map(human).join(", ")
                            : "No allergens listed"}
                        </small>
                      </div>
                      <button
                        className="outline"
                        aria-label={"Add " + d.name + " to group"}
                        disabled={busy}
                        onClick={() =>
                          load({ action: "add", dish_id: d.id, name: d.name })
                        }
                      >
                        <Plus size={15} />
                        Add
                      </button>
                    </article>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {!busy && !menu && (
          <button className="outline" onClick={() => load()}>
            Retry
          </button>
        )}
      </section>
    </main>
  );
}
