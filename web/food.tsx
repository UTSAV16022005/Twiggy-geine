import { useEffect, useState } from "react";
import {
  languageOptions,
  translation,
  speechLocale,
  type Language,
  type LanguageOption,
} from "../src/languages";
import { Suggestions } from "./suggestions";
import { MapResults } from "./maps";
import { indiaMeal } from "../src/meal";
import {
  ArrowRight,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Flame,
  Languages,
  List,
  Map as MapIcon,
  Leaf,
  Mic,
  Minus,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Utensils,
} from "lucide-react";
import {
  featured,
  title,
  price,
  human,
  rank,
  diets,
  type Dish,
  type Profile,
  type Data,
} from "./api";

export function Photo({ name }: { name: string }) {
  const dish = title(name);
  const i = featured.findIndex((n) => dish === n || dish.endsWith(" " + n));
  if (i < 0)
    return (
      <div className="placeholder" aria-hidden>
        <Utensils size={26} />
      </div>
    );
  return (
    <div className="photoframe" aria-hidden>
      <div
        className="sprite"
        style={{
          backgroundPosition:
            (i % 2) * 100 + "% " + (Math.floor(i / 2) * 100) / 3 + "%",
        }}
      />
    </div>
  );
}
export function Diet({ type }: { type: Dish["veg_type"] }) {
  return (
    <span
      aria-label={
        type === "veg"
          ? "Vegetarian"
          : type === "egg"
            ? "Contains egg"
            : "Non-vegetarian"
      }
      className={"diet " + type}
    >
      <i />
    </span>
  );
}
export function Stepper({
  value,
  change,
  disabled,
}: {
  value: number;
  change: (n: number) => void;
  disabled: boolean;
}) {
  return (
    <div className="step">
      <button
        disabled={disabled}
        aria-label="Decrease quantity"
        onClick={() => change(value - 1)}
      >
        <Minus size={15} />
      </button>
      <b>{value}</b>
      <button
        disabled={disabled || value >= 100}
        aria-label="Increase quantity"
        onClick={() => change(value + 1)}
      >
        <Plus size={15} />
      </button>
    </div>
  );
}
type CardProps = {
  data: Data;
  inspect: (d: Dish) => void;
  add: (d: Dish) => void;
  busy: boolean;
};
function FoodCard({
  dish,
  inspect,
  add,
  busy,
  data,
}: CardProps & { dish: Dish }) {
  const count = data.cart.items.find((item) => item.id === dish.id)?.quantity;
  return (
    <article className="foodcard">
      <button
        className="foodInfo"
        onClick={() => inspect(dish)}
        aria-label={"Details for " + dish.name}
      >
        <div className="foodpic">
          <Photo name={dish.name} />
          <Diet type={dish.veg_type} />
          <span className="rating">
            <Star size={12} fill="currentColor" />
            {dish.rating.toFixed(1)}
          </span>
        </div>
        <div className="foodcopy">
          <strong>{title(dish.name)}</strong>
          <span>
            {dish.restaurant.name}
            <i /> <Clock3 size={13} />
            {dish.eta_minutes} min
          </span>
          <b>{price(dish.price)}</b>
        </div>
      </button>
      <button
        disabled={busy}
        className="plus"
        onClick={() => add(dish)}
        aria-label={"Add " + dish.name}
      >
        {count && <span>{count}</span>}
        <Plus size={18} strokeWidth={2.5} />
      </button>
    </article>
  );
}
export function Picks(
  props: CardProps & { explore: () => void; token: string },
) {
  const [tuned, tune] = useState(false);
  const [index, set] = useState(0);
  const { cart } = props.data;
  const eligible = props.data.dishes.filter(
    (d) =>
      (!cart.restaurant_id || cart.restaurant_id === d.restaurant.id) &&
      cart.total + d.price <= (cart.max_total ?? Infinity),
  );
  const best = rank(eligible, props.data.profile.budget).filter((d) =>
    featured.includes(title(d.name)),
  );
  const custom = tuned || !best.length;
  const slide = (dir: number) => set((index + dir + best.length) % best.length);
  const shown = Array.from(
    { length: Math.min(4, best.length) },
    (_, i) => best[(index + i) % best.length],
  );
  return (
    <section className="picks">
      <div className="sectionhead picksHeader">
        <h2>
          <Sparkles size={22} className="accent" fill="currentColor" />
          Genie’s picks
        </h2>
        {best.length > 0 && (
          <button
            className="tuneButton"
            aria-pressed={tuned}
            onClick={() => tune(!tuned)}
          >
            <SlidersHorizontal size={15} />
            {tuned ? "Show featured" : "Personalize"}
          </button>
        )}
        <div className="sectioncontrols">
          <button className="all" onClick={props.explore}>
            View all <ArrowRight size={16} />
          </button>
          {!custom && best.length > 4 && (
            <>
              <button
                className="circle"
                aria-label="Previous picks"
                onClick={() => slide(-1)}
              >
                <ChevronLeft size={17} />
              </button>
              <button
                className="circle"
                aria-label="Next picks"
                onClick={() => slide(1)}
              >
                <ChevronRight size={17} />
              </button>
            </>
          )}
        </div>
      </div>
      {custom ? (
        <Suggestions
          key={props.data.profile.city}
          data={props.data}
          inspect={props.inspect}
          token={props.token}
        />
      ) : (
        <div className="cards">
          {shown.map((d) => (
            <FoodCard key={d.id} {...props} dish={d} />
          ))}
        </div>
      )}
    </section>
  );
}
export function Explore(props: CardProps) {
  const [map, showMap] = useState(false);
  const [text, query] = useState("");
  const [filter, set] = useState("All");
  const [sort, by] = useState("Recommended");
  const { dishes, profile } = props.data;
  const visible = dishes.filter(
    (d) =>
      (filter === "All" || filter === d.restaurant.cuisine) &&
      (d.name + " " + d.restaurant.name + " " + d.restaurant.cuisine)
        .toLowerCase()
        .includes(text.toLowerCase().trim()),
  );
  const items = rank(visible, profile.budget);
  if (sort === "Price") items.sort((a, b) => a.price - b.price);
  if (sort === "Fastest") items.sort((a, b) => a.eta_minutes - b.eta_minutes);
  if (sort === "Rating") items.sort((a, b) => b.rating - a.rating);
  return (
    <section className="page">
      <div className="exploreHeading">
        <h1>
          Explore <span>nearby</span>
        </h1>
        <div className="viewToggle" role="group" aria-label="Explore view">
          <button aria-pressed={!map} onClick={() => showMap(false)}>
            <List size={16} />
            List
          </button>
          <button aria-pressed={map} onClick={() => showMap(true)}>
            <MapIcon size={16} />
            Map
          </button>
        </div>
      </div>
      <div className="filters">
        <label className="search">
          <Search size={19} />
          <input
            aria-label="Search dishes or restaurants"
            placeholder="Search dishes or restaurants"
            value={text}
            onChange={(e) => query(e.target.value)}
          />
        </label>
        <select
          aria-label="Sort by"
          value={sort}
          onChange={(e) => by(e.target.value)}
        >
          {["Recommended", "Price", "Fastest", "Rating"].map((s) => (
            <option key={s} value={s}>
              {map && s === "Recommended" ? "Nearest" : s}
            </option>
          ))}
        </select>
      </div>
      <div className="chips filtersRow">
        {["All", ...new Set(dishes.map((d) => d.restaurant.cuisine))].map(
          (f) => (
            <button
              key={f}
              className={filter === f ? "selected" : ""}
              onClick={() => set(f)}
            >
              {f}
            </button>
          ),
        )}
      </div>
      {map ? (
        visible.length > 0 && (
          <MapResults
            key={profile.city + ":" + filter + ":" + text}
            profile={profile}
            dishes={visible}
            inspect={props.inspect}
            sort={sort}
          />
        )
      ) : (
        <div className="list">
          {items.map((d) => (
            <button
              className="row dishRow"
              key={d.id}
              onClick={() => props.inspect(d)}
            >
              <Photo name={d.name} />
              <div className="grow">
                <b>{d.name}</b>
                <small>
                  {d.restaurant.name} · {d.eta_minutes} min
                </small>
                <small>
                  <Diet type={d.veg_type} />
                  <Star className="gold" fill="currentColor" size={13} />
                  {d.rating.toFixed(1)}
                </small>
              </div>
              <b>{price(d.price)}</b>
              <ChevronRight size={18} />
            </button>
          ))}
        </div>
      )}
      {!items.length && (
        <p className="muted">
          No matching dishes here. Try a different dish or cuisine.
        </p>
      )}
    </section>
  );
}
export function DishDetails({
  dish,
  add,
  busy,
}: Pick<CardProps, "add" | "busy"> & { dish: Dish }) {
  return (
    <>
      <div className="detailpic">
        <Photo name={dish.name} />
      </div>
      <p className="row">
        <Diet type={dish.veg_type} />
        {dish.restaurant.name} · {dish.restaurant.cuisine}
      </p>
      <p className="row">
        <Star size={16} className="gold" fill="currentColor" />
        {dish.rating.toFixed(1)}
        <Clock3 size={16} />
        {dish.eta_minutes} min <Flame size={16} className="accent" />
        Spice {dish.spice_level}/5
      </p>
      <p>
        <b>Listed allergens</b>
        <br />
        {dish.allergens.map(human).join(", ") || "None listed"}
      </p>
      <p className="muted">
        Images illustrate the dish. Kitchen cross-contact information is
        unavailable.
      </p>
      <button
        className="primary wide"
        disabled={busy}
        onClick={() => add(dish)}
      >
        Add to cart · {price(dish.price)}
      </button>
    </>
  );
}

type Speech = {
  lang: string;
  onresult: (e: { results: { transcript: string }[][] }) => void;
  onerror: () => void;
  onend: () => void;
  start: () => void;
  stop: () => void;
};
type ComposerProps = {
  followUp?: boolean;
  language: LanguageOption;
  effectiveLanguage: Language;
  chooseLanguage: (value: LanguageOption) => void;
  send: (message: string) => void;
  profile: Profile;
  preferences: () => void;
  busy: boolean;
  notify: (message: string) => void;
};
export function Composer({
  followUp,
  language,
  effectiveLanguage,
  chooseLanguage,
  send,
  profile,
  preferences,
  busy,
  notify,
}: ComposerProps) {
  const [text, set] = useState("");
  const [speech, listen] = useState<Speech>();
  useEffect(
    () => () => {
      if (speech) {
        speech.onresult = () => {};
        speech.onend = () => {};
        speech.onerror = () => {};
        speech.stop();
      }
    },
    [speech],
  );
  const submit = () => {
    if (!busy && text.trim()) {
      speech?.stop();
      send(text.trim());
      set("");
    }
  };
  const browser = window as Window & {
    SpeechRecognition?: new () => Speech;
    webkitSpeechRecognition?: new () => Speech;
  };
  const Recognizer =
    browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  function mic() {
    if (speech) {
      speech.stop();
      return;
    }
    if (!Recognizer) return;
    window.speechSynthesis?.cancel();
    const s = new Recognizer();
    s.lang = speechLocale(effectiveLanguage);
    s.onresult = (e) => set(e.results[0][0].transcript.slice(0, 1000));
    s.onerror = () =>
      notify(
        "Microphone unavailable. Check your browser permissions or type your request.",
      );
    s.onend = () => listen(undefined);
    try {
      s.start();
      listen(s);
    } catch {
      notify("Voice input is unavailable in this browser.");
    }
  }
  return (
    <div className="composer">
      <textarea
        lang={effectiveLanguage}
        aria-label="Message Genie"
        maxLength={1000}
        rows={2}
        value={text}
        placeholder={
          speech
            ? "Listening…"
            : (translation(effectiveLanguage)?.example ??
              (followUp
                ? "Ask Genie or edit your order…"
                : "Try “Something spicy under ₹300, ready in 30 minutes”"))
        }
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="bar">
        <button
          onClick={preferences}
          className="preferences"
          aria-label="Preferences"
          title="Preferences"
        >
          <SlidersHorizontal size={16} />
          <span>Preferences</span>
        </button>
        <button className="dietLabel" onClick={preferences}>
          {profile.diet === "nonveg" ? (
            <Utensils size={14} />
          ) : (
            <Leaf size={15} />
          )}
          {diets[profile.diet]}
          {profile.allergens.length
            ? " · " + profile.allergens.length + " excluded"
            : ""}
        </button>
        <div className="grow" />
        <label className="chatLanguage" title="Chat and voice language">
          <Languages size={16} aria-hidden />
          <select
            aria-label="Chat language"
            value={language}
            disabled={!!speech || busy}
            onChange={(e) => chooseLanguage(e.target.value as LanguageOption)}
          >
            {languageOptions.map((code) => (
              <option
                key={code}
                value={code}
                lang={code === "auto" ? "en" : code}
              >
                {code === "auto"
                  ? "Auto"
                  : (translation(code)?.name ?? "English")}
              </option>
            ))}
          </select>
        </label>
        {Recognizer && (
          <button
            className={"mic " + (speech ? "listening" : "")}
            onClick={mic}
            aria-label={speech ? "Stop listening" : "Voice input"}
          >
            <Mic size={21} />
          </button>
        )}
        <button
          className="send"
          aria-label="Send message"
          disabled={busy}
          onClick={() => {
            if (!text.trim()) notify("Type what you’re craving first.");
            else submit();
          }}
        >
          {busy ? (
            <i className="spinner" />
          ) : (
            <ArrowUp size={23} strokeWidth={2.4} />
          )}
        </button>
      </div>
    </div>
  );
}
const prompts = [
  ["🌶️", "Something spicy", "Suggest something spicy"],
  ["⚡", "Under 30 min", "Suggest something ready within 30 minutes"],
  ["💸", "Under ₹300", "Suggest a dish under ₹300"],
];
export function Welcome(props: ComposerProps) {
  const meal = indiaMeal();
  const icons = { breakfast: "☀️", lunch: "🍛", snack: "🥪", dinner: "🍽️" };
  return (
    <div className="welcome">
      <img className="hero" alt="" src="/genie.svg" />
      <h1>
        What are you <span>craving?</span>
      </h1>
      <Composer {...props} />
      <div className="chips prompts">
        {[
          ...prompts,
          [icons[meal], human(meal) + " ideas", "Suggest a " + meal],
        ].map(([icon, label, message]) => (
          <button
            key={label}
            disabled={props.busy}
            onClick={() => props.send(message)}
          >
            <span>{icon}</span>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
