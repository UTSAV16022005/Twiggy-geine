import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Check,
  ChevronRight,
  Clock,
  LogOut,
  MapPin,
  ReceiptText,
  ShoppingBag,
  Store,
  Leaf,
  Flame,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  allergies,
  cities,
  diets,
  human,
  price,
  type Cart,
  type Order,
  type Profile,
  type Panel,
  type Session,
  type Data,
} from "./api";
import { Photo, Stepper } from "./food";
import { DeliveryPicker, OrderMap } from "./maps";
import { Invite, Split } from "./group";

export function Modal({
  title,
  children,
  close,
  drawer = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  drawer?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={drawer ? "drawer" : ""}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialogBody">
        <div className="sectionhead">
          <h2>{title}</h2>
          <button className="circle" aria-label="Close" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Account({
  session,
  open,
  logout,
}: {
  session: Session;
  open: (p: Panel) => void;
  logout: () => void;
}) {
  return (
    <div className="stack">
      <p className="muted">
        {session.email || "Guest session · Bengaluru and five other cities"}
      </p>
      <button className="accountLink" onClick={() => open("preferences")}>
        <SlidersHorizontal size={19} />
        Food preferences
        <ChevronRight size={17} />
      </button>
      <button className="accountLink" onClick={() => open("location")}>
        <MapPin size={19} />
        Delivery address
        <ChevronRight size={17} />
      </button>
      {session.email ? (
        <button className="outline" onClick={logout}>
          <LogOut size={17} />
          Sign out
        </button>
      ) : (
        <>
          <button className="primary" onClick={() => open("signup")}>
            Create account
          </button>
          <button className="outline" onClick={() => open("login")}>
            Log in
          </button>
          <small>
            Guest carts and orders stay in this session. Signing in opens a
            separate cart.
          </small>
        </>
      )}
    </div>
  );
}

type ProfileFormProps = {
  data: Data;
  mode: "signup" | "login" | "location" | "preferences";
  save: (p: Profile, credentials?: { email: string; password: string }) => void;
  busy: boolean;
  open: (p: Panel) => void;
};
export function ProfileForm({
  data,
  mode,
  save,
  busy,
  open,
}: ProfileFormProps) {
  const [p, set] = useState<Profile>(data.profile);
  const [pinEdited, editPin] = useState(false);
  const auth = mode === "signup" || mode === "login";
  const address = mode === "location" || mode === "signup";
  const preferences = mode === "preferences" || mode === "signup";
  const change = (update: Partial<Profile>) => set({ ...p, ...update });
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        save(
          { ...p, address: p.address?.trim() || undefined },
          auth
            ? {
                email: String(form.get("email")).trim(),
                password: String(form.get("password")),
              }
            : undefined,
        );
      }}
    >
      {auth && (
        <>
          <label>
            Email
            <input
              type="email"
              name="email"
              autoComplete="email"
              placeholder="you@example.com"
              required
            />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              minLength={10}
              maxLength={256}
              required
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              placeholder="At least 10 characters"
            />
          </label>
        </>
      )}
      {address && (
        <>
          <label>
            City
            <select
              value={p.city}
              onChange={(e) =>
                change({
                  city: e.target.value as Profile["city"],
                  address: undefined,
                  coordinates: undefined,
                })
              }
            >
              {cities.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Delivery address
            <input
              value={p.address ?? ""}
              maxLength={300}
              onChange={(e) =>
                change({
                  address: e.target.value,
                  coordinates: pinEdited ? p.coordinates : undefined,
                })
              }
              placeholder="Flat, street and area"
            />
          </label>
          <DeliveryPicker
            key={p.city}
            profile={p}
            change={(coordinates) => {
              editPin(true);
              change({ coordinates });
            }}
          />
        </>
      )}
      {preferences && (
        <>
          <label>
            Diet
            <select
              value={p.diet}
              onChange={(e) =>
                change({ diet: e.target.value as Profile["diet"] })
              }
            >
              {Object.entries(diets).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Default budget (₹)
            <input
              type="number"
              min={0}
              max={10000000}
              required
              defaultValue={p.budget}
              onChange={(e) => change({ budget: Number(e.target.value) })}
            />
          </label>
          <fieldset>
            <legend>Exclude allergens</legend>
            <div className="chips">
              {allergies.map((a) => (
                <button
                  key={a}
                  type="button"
                  aria-pressed={p.allergens.includes(a)}
                  onClick={() =>
                    change({
                      allergens: p.allergens.includes(a)
                        ? p.allergens.filter((v) => v !== a)
                        : [...p.allergens, a],
                    })
                  }
                >
                  {p.allergens.includes(a) && <Check size={13} />}
                  {human(a)}
                </button>
              ))}
            </div>
          </fieldset>
        </>
      )}
      {!auth && !!data.cart.items.length && (
        <div className="warning">
          <AlertCircle size={18} />
          Changes reset the chat and clear any incompatible cart.
        </div>
      )}
      <button className="primary" disabled={busy}>
        {mode === "signup"
          ? "Create account"
          : mode === "login"
            ? "Log in"
            : "Save changes"}
      </button>
      {auth && (
        <button
          type="button"
          onClick={() => open(mode === "login" ? "signup" : "login")}
        >
          {mode === "login"
            ? "Create an account"
            : "Already registered? Log in"}
        </button>
      )}
    </form>
  );
}

export function CartPanel({
  invitation,
  pause,
  share,
  data,
  busy,
  edit,
  review,
  pairing,
  explore,
}: {
  data: Data;
  busy: boolean;
  edit: (id: string, n: number) => void;
  review: () => void;
  pairing: () => void;
  invitation: string;
  share: (start: boolean) => void;
  pause: (paused: boolean) => void;
  explore: () => void;
}) {
  const { cart, profile } = data;
  const restaurant = data.dishes.find(
    (d) => d.restaurant.id === cart.restaurant_id,
  )?.restaurant;
  if (!cart.items.length)
    return (
      <div className="empty">
        <ShoppingBag />
        <h3>Your cart is empty</h3>
        <p>Pick a dish or ask Genie for ideas.</p>
        <button className="primary" onClick={explore}>
          Explore dishes
        </button>
      </div>
    );
  return (
    <div className="cartContents">
      <h3>{restaurant?.name}</h3>
      <small className="row">
        <MapPin size={15} />
        {profile.address || profile.city} · {cart.eta_minutes} min
      </small>
      {cart.items.map((d) => (
        <div className="row cartLine" key={d.id}>
          <Photo name={d.name} />
          <div className="grow">
            <b>{d.name}</b>
            <small>{price(d.price)} each</small>
            <Stepper
              value={d.quantity}
              disabled={busy}
              change={(n) => edit(d.id, n)}
            />
          </div>
          <b>{price(d.subtotal)}</b>
        </div>
      ))}
      <button className="textbutton pairDish" disabled={busy} onClick={pairing}>
        What goes with this? <ChevronRight size={15} />
      </button>
      <div className="row total">
        Total<b>{price(cart.total)}</b>
      </div>
      {cart.max_total !== null && (
        <div className="budgetMeter">
          <div className="row">
            <span>Limit {price(cart.max_total)}</span>
            <b>{price(cart.max_total - cart.total)} left</b>
          </div>
          <progress
            value={cart.total}
            max={cart.max_total || 1}
            aria-label="Cart spending limit"
          />
        </div>
      )}
      {cart.over_budget && (
        <div className="warning">
          <AlertCircle size={16} />
          Above your {price(cart.budget)} budget
        </div>
      )}
      {cart.contributions && (
        <Split people={cart.contributions} active={!!cart.sharing_until} />
      )}
      <button className="primary wide" disabled={busy} onClick={review}>
        Review with Genie <ChevronRight size={18} />
      </button>
      <small className="center">You’ll confirm before ordering.</small>
      <Invite
        url={invitation}
        pause={pause}
        paused={cart.paused}
        until={cart.sharing_until}
        busy={busy}
        change={share}
      />
    </div>
  );
}
const lifecycle = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];
export function OrderCard({
  order,
  cancel,
  busy,
}: {
  order: Order;
  cancel: (id: string) => void;
  busy: boolean;
}) {
  const step = lifecycle.indexOf(order.status);
  return (
    <article className="orderCard">
      <div className="row">
        <ReceiptText size={20} />
        <b className="grow">Order #{order.order_id.slice(0, 8)}</b>
        <b>{price(order.total)}</b>
      </div>
      <small>
        {new Date(order.created_at).toLocaleString("en-IN")} · {order.city}
      </small>
      <p>{order.items.map((d) => d.quantity + " × " + d.name).join(", ")}</p>
      <div className="row status">
        <Clock size={16} />
        {human(order.status)}
      </div>
      {step >= 0 && (
        <div className="progress" aria-label={"Step " + (step + 1) + " of 5"}>
          {lifecycle.map((s, i) => (
            <i key={s} className={i <= step ? "done" : ""} />
          ))}
        </div>
      )}
      {order.contributions && (
        <Split people={order.contributions} active={false} />
      )}
      <OrderMap order={order} />
      {step >= 0 && step < 2 && (
        <button
          disabled={busy}
          className="textbutton"
          onClick={() => cancel(order.order_id)}
        >
          Cancel order
        </button>
      )}
    </article>
  );
}
export function Summary({
  cart,
  restaurant,
}: {
  cart: Cart;
  restaurant?: string;
}) {
  return (
    <div className="summary">
      <div className="row receiptHead">
        <Store size={16} />
        <b className="grow">{restaurant ?? "Order review"}</b>
        <span>
          <Clock size={14} />
          {cart.eta_minutes} min
        </span>
      </div>
      {cart.items.map((i) => (
        <div className="row receiptDish" key={i.id}>
          <Photo name={i.name} />
          <div className="grow">
            <b>
              {i.quantity} × {i.name}
            </b>
            <small>
              <Flame size={13} /> Spice {i.spice_level}/5
            </small>
            {i.allergens.length > 0 && (
              <small>Contains {i.allergens.map(human).join(", ")}</small>
            )}
          </div>
          <b>{price(i.subtotal)}</b>
        </div>
      ))}
      {(cart.exclude_allergens.length > 0 || cart.diet !== "nonveg") && (
        <div className="receiptChecks">
          {cart.diet !== "nonveg" && (
            <span>
              <Leaf size={14} />
              {diets[cart.diet]}
            </span>
          )}
          {cart.exclude_allergens.length > 0 && (
            <span>
              <Check size={14} />
              Excluded{" "}
              {cart.exclude_allergens.map(human).join(", ").toLowerCase()}
            </span>
          )}
        </div>
      )}
      <div className="row total">
        <small>
          {cart.max_total !== null
            ? price(cart.max_total - cart.total) +
              " left of " +
              price(cart.max_total)
            : "Order total"}
        </small>
        <b>Total {price(cart.total)}</b>
      </div>
    </div>
  );
}
