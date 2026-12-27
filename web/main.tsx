import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ChevronDown,
  Compass,
  MapPin,
  ReceiptText,
  ShoppingBag,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/manrope";
import "./style.css";
import "./mobile.css";
import {
  ApiError,
  request,
  events,
  snapshot,
  totalItems,
  type Session,
  type View,
  type Exchange,
  type Data,
  type Reply,
  type Panel,
  type Profile,
  type Dish,
  type Order,
  type HostCart,
} from "./api";
import { Account, CartPanel, Modal, ProfileForm, OrderCard } from "./panels";
import { Composer, DishDetails, Explore, Picks, Welcome } from "./food";
import { Thread, type Active } from "./chat";
import { languageOptions, type LanguageOption } from "../src/languages";
import { Join } from "./group";

const nav = [
  ["chat", "Ask Genie", Sparkles],
  ["explore", "Explore", Compass],
  ["orders", "My orders", ReceiptText],
] as const;
const labels = {
  cart: "Your cart",
  account: "Your account",
  login: "Welcome back",
  signup: "Create your account",
  preferences: "Food preferences",
  location: "Delivery location",
  dish: "Dish details",
};
function stored<T>(key: string, fallback: T): T {
  try {
    return (
      JSON.parse(sessionStorage.getItem("twiggy." + key) ?? "null") ?? fallback
    );
  } catch {
    return fallback;
  }
}
function remember(key: string, value: unknown) {
  sessionStorage.setItem("twiggy." + key, JSON.stringify(value));
}
function App() {
  const [session, setSession] = useState<Session | undefined>(() =>
    stored("session", undefined),
  );
  const [data, setData] = useState<Data>();
  const [view, navigate] = useState<View>("chat");
  const [panel, open] = useState<Panel>(null);
  const [selected, select] = useState<Dish>();
  const [history, setHistory] = useState<Exchange[]>(() =>
    stored("history", []),
  );
  const [language, setLanguage] = useState<LanguageOption>(() => {
    const value = stored<LanguageOption>("language", "auto");
    return languageOptions.includes(value) ? value : "auto";
  });
  const [pending, active] = useState<Active>();
  const [busy, wait] = useState(false);
  const [error, setError] = useState("");
  const [toast, notify] = useState("");
  const [boot, refresh] = useState(0);
  const lock = useRef(false);
  const token = session?.token;
  const [invitation, setInvitation] = useState("");
  const sharing = data?.cart.sharing_until;
  useEffect(() => {
    if (!token || !sharing) {
      setInvitation("");
      return;
    }
    let active = true;
    const timer = setInterval(async () => {
      if (lock.current || document.hidden) return;
      try {
        const cart = await request<HostCart>("cart", token);
        if (active && !lock.current)
          setData((d) =>
            d && cart.version >= d.cart.version ? { ...d, cart } : d,
          );
      } catch {
        /* Normal user actions surface expired sessions. */
      }
    }, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [token, sharing]);
  function saveHistory(next: Exchange[]) {
    remember("history", next.slice(-30));
    setHistory(next.slice(-30));
  }
  function switchAccount(account?: Session) {
    saveHistory([]);
    remember("session", account ?? null);
    setSession(account);
    setData(undefined);
    navigate("chat");
    open(null);
  }
  useEffect(() => {
    let dead = false;
    async function start() {
      const account =
        session ?? (await request<Session>("guest", undefined, {}));
      if (dead) return;
      if (!session) {
        switchAccount(account);
        return;
      }
      const next = await snapshot(account.token);
      if (!dead) setData(next);
    }
    start().catch((e) => {
      if (dead) return;
      if (e.code === "UNAUTHORIZED") switchAccount();
      else setError(e.message);
    });
    return () => {
      dead = true;
    };
  }, [session, boot]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => notify(""), 3800);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    setError("");
  }, [panel]);
  const watch = data?.orders
    .filter((o) => !["DELIVERED", "CANCELLED"].includes(o.status))
    .map((o) => o.order_id)
    .slice(0, 3)
    .join(",");
  useEffect(() => {
    if (!watch || !token) return;
    const controller = new AbortController();
    const { signal } = controller;
    function connect(id: string) {
      events("orders/" + id + "/events", token!, signal, (_kind, payload) => {
        const { status } = payload as Order;
        setData(
          (d) =>
            d && {
              ...d,
              orders: d.orders.map((o) =>
                o.order_id === id ? { ...o, status } : o,
              ),
            },
        );
      }).catch(() => {
        if (!signal.aborted)
          setTimeout(() => {
            if (!signal.aborted) connect(id);
          }, 3000);
      });
    }
    watch.split(",").forEach(connect);
    return () => controller.abort();
  }, [watch, token]);
  useEffect(() => {
    if (!token) return;
    let current = true;
    function sync() {
      if (!lock.current)
        snapshot(token!)
          .then((next) => {
            if (current && !lock.current) setData(next);
          })
          .catch(() => {});
    }
    window.addEventListener("focus", sync);
    return () => {
      current = false;
      window.removeEventListener("focus", sync);
    };
  }, [token]);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === "UNAUTHORIZED") {
        switchAccount();
        notify("Your session expired. Please sign in again.");
        return;
      }
      if (e instanceof ApiError && e.code === "CART_CHANGED" && token) {
        const cart = await request<HostCart>("cart", token).catch(
          () => undefined,
        );
        if (cart) setData((d) => d && { ...d, cart });
      }
      const msg = e instanceof Error ? e.message : "Something went wrong.";
      if (panel) setError(msg);
      else notify(msg);
      if (e instanceof ApiError && e.code === "STALE_REPLY") saveHistory([]);
    } finally {
      lock.current = false;
      wait(false);
      active(undefined);
    }
  }
  if (!session || !data)
    return (
      <div className="loading">
        <img alt="Genie" src="/genie.svg" />
        {error ? (
          <>
            <p>{error}</p>
            <button
              className="outline"
              onClick={() => {
                setError("");
                refresh(boot + 1);
              }}
            >
              Retry
            </button>
          </>
        ) : (
          <b>Finding nearby dishes…</b>
        )}
      </div>
    );
  const user = session;
  const current = data;
  const go = (page: View) => {
    navigate(page);
    open(null);
    window.scrollTo(0, 0);
  };
  const reset = () =>
    run(async () => {
      await request("chat", token, undefined, "DELETE");
      saveHistory([]);
      setData(await snapshot(user.token));
      go("chat");
    });
  const send = (prompt: string) =>
    run(async () => {
      if (!history.length || view !== "chat") go("chat");
      open(null);
      active({ prompt, text: "" });
      let reply: Reply | undefined;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60000);
      try {
        await events(
          "chat",
          user.token,
          controller.signal,
          (kind, value) => {
            if (kind === "tool_start")
              active({
                prompt,
                text: "",
                tool: (value as { name: string }).name,
              });
            if (kind === "text")
              active((old) => ({
                prompt,
                text: (old?.text ?? "") + (value as { delta: string }).delta,
              }));
            if (kind === "done") reply = value as Reply;
          },
          {
            message: prompt,
            language,
            reply_to: history.at(-1)?.reply.turn_id,
          },
        );
        if (!reply)
          throw new Error(
            "The connection ended. Check your cart and orders before retrying.",
          );
        active(undefined);
        saveHistory([...history, { prompt, reply }]);
      } finally {
        clearTimeout(timeout);
        // A preference-only message can change eligible dishes without
        // changing the cart. Refresh Explore as well as order history.
        setData(await snapshot(user.token));
      }
    });
  const cartChange = (path: string, body: unknown) =>
    run(async () => {
      let cart: HostCart;
      if (path === "update")
        cart = await request<HostCart>("group/quantity", token, body);
      else {
        await request("cart/" + path, token, body);
        cart = await request<HostCart>("cart", token);
      }
      setData(
        cart.items.length ? { ...current, cart } : await snapshot(user.token),
      );
      if (history.length) {
        const reply = await request<Reply>("chat", token, {
          message: "View cart",
          language,
        });
        saveHistory([...history, { prompt: "Updated cart", reply }]);
      }
      if (panel || view !== "chat" || !history.length) open("cart");
    });
  const cards = {
    data,
    busy,
    inspect: (dish: Dish) => {
      select(dish);
      open("dish");
    },
    add: (d: Dish) => cartChange("add", { dish_id: d.id, quantity: 1 }),
  };
  const composer = {
    language,
    effectiveLanguage:
      language === "auto" ? (history.at(-1)?.reply.language ?? "en") : language,
    chooseLanguage: (value: LanguageOption) => {
      remember("language", value);
      setLanguage(value);
    },
    profile: data.profile,
    busy,
    preferences: () => open("preferences"),
    send,
    notify,
  };
  const count = totalItems(data.cart);
  const save = (
    p: Profile,
    credentials?: { email: string; password: string },
  ) =>
    run(async () => {
      if (credentials) {
        const account = await request<Session>(
          "auth/" + panel,
          undefined,
          panel === "signup" ? { ...credentials, profile: p } : credentials,
        );
        await request("auth/logout", token, {}).catch(() => {});
        switchAccount({ ...account, email: credentials.email });
        notify(panel === "signup" ? "Your account is ready." : "Welcome back.");
      } else {
        const edited = await request<{ cart_cleared: boolean }>(
          "profile",
          token,
          p,
          "PUT",
        );
        await request("chat", token, undefined, "DELETE");
        saveHistory([]);
        setData(await snapshot(user.token));
        open(null);
        notify(
          edited.cart_cleared
            ? "Saved. Your previous cart was incompatible and has been cleared."
            : "Preferences saved.",
        );
      }
    });
  const cartProps = {
    data,
    busy,
    invitation,
    share: (start: boolean) =>
      run(async () => {
        if (start) {
          const { key } = await request<{ key: string }>(
            "group",
            user.token,
            {},
          );
          setInvitation(location.origin + "/#join=" + key);
        } else {
          await request("group", user.token, undefined, "DELETE");
          setInvitation("");
        }
        const cart = await request<HostCart>("cart", user.token);
        setData({ ...current, cart });
      }),
    edit: (dish_id: string, quantity: number) =>
      cartChange("update", {
        dish_id,
        quantity,
        version: current.cart.version,
      }),
    pause: (paused: boolean) =>
      run(async () => {
        const cart = await request<HostCart>("group/pause", user.token, {
          paused,
          version: current.cart.version,
        });
        setData((d) => d && { ...d, cart });
      }),
    review: () => send("Preview order"),
    pairing: () => send("Suggest something to go with my cart"),
    explore: () => go("explore"),
  };
  const withChat = view === "chat" && (history.length > 0 || !!pending);
  return (
    <>
      <header>
        <div className="topbar">
          <button
            className="brand"
            onClick={() => go("chat")}
            aria-label="Twiggy Genie home"
          >
            <img src="/genie.svg" alt="" />
            <strong>
              Twiggy <span>Genie</span>
            </strong>
          </button>
          <nav>
            {nav.map(([page, name, Icon]) => (
              <button
                key={page}
                aria-current={page === view ? "page" : undefined}
                onClick={() => go(page)}
              >
                <Icon size={18} />
                {name}
              </button>
            ))}
          </nav>
          <div className="topActions">
            <button className="location" onClick={() => open("location")}>
              <MapPin className="accent" size={18} />
              {data.profile.city}
              <ChevronDown size={14} />
            </button>
            <button
              className="cartButton"
              aria-label={"Cart, " + count + " items"}
              onClick={() => open("cart")}
            >
              <ShoppingBag size={18} />
              <span>Cart</span>
              <b>{count}</b>
            </button>
            <button
              className="avatar"
              aria-label="Account"
              onClick={() => open("account")}
            >
              {session.email ? (
                session.email[0].toUpperCase()
              ) : (
                <UserRound size={20} />
              )}
            </button>
          </div>
        </div>
      </header>
      <main
        className={withChat ? "conversation" : view === "chat" ? "home" : ""}
      >
        {view === "chat" &&
          (withChat ? (
            <div className={"chatGrid " + (count ? "withCart" : "")}>
              <div className="chatMain">
                <Thread {...{ history, pending, data, busy, send, reset }} />
                <div className="dock">
                  <Composer {...composer} followUp />
                </div>
              </div>
              {count > 0 && (
                <aside>
                  <h2>
                    <ShoppingBag size={21} />
                    Your cart
                  </h2>
                  <CartPanel {...cartProps} />
                </aside>
              )}
            </div>
          ) : (
            <>
              <Welcome {...composer} />
              <Picks
                {...cards}
                token={user.token}
                explore={() => go("explore")}
              />
            </>
          ))}
        {view === "explore" && <Explore {...cards} />}
        {view === "orders" && (
          <section className="page">
            <h1>
              My <span>orders</span>
            </h1>
            <p className="muted">
              Simulated deliveries · No payments are collected.
            </p>
            {data.orders.length ? (
              <div className="list">
                {data.orders.map((order) => (
                  <OrderCard
                    order={order}
                    busy={busy}
                    key={order.order_id}
                    cancel={(id) => send("Cancel order " + id)}
                  />
                ))}
              </div>
            ) : (
              <div className="empty">
                <ReceiptText />
                <h3>No orders yet</h3>
                <p>Your orders and delivery updates will appear here.</p>
                <button className="primary" onClick={() => go("chat")}>
                  Ask Genie
                </button>
              </div>
            )}
          </section>
        )}
      </main>
      {panel && (
        <Modal
          key={panel}
          title={panel === "dish" && selected ? selected.name : labels[panel]}
          close={() => {
            if (!busy) open(null);
          }}
          drawer={panel === "cart"}
        >
          {panel === "account" ? (
            <Account
              session={session}
              open={open}
              logout={() =>
                run(async () => {
                  await request("auth/logout", token, {});
                  switchAccount();
                })
              }
            />
          ) : panel === "cart" ? (
            <CartPanel {...cartProps} />
          ) : panel === "dish" ? (
            selected && <DishDetails {...cards} dish={selected} />
          ) : (
            <ProfileForm {...{ data, busy, save, open }} mode={panel} />
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </Modal>
      )}
      {toast && (
        <div role="status" className="toast">
          {toast}
          <button aria-label="Dismiss" onClick={() => notify("")}>
            <X size={17} />
          </button>
        </div>
      )}
    </>
  );
}
const root = createRoot(document.getElementById("root")!);
function render() {
  const invite = new URLSearchParams(location.hash.slice(1)).get("join");
  root.render(
    invite !== null ? <Join key={invite} invite={invite} /> : <App />,
  );
}
window.addEventListener("hashchange", render);
render();
