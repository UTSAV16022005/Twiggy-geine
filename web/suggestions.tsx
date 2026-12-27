import { useEffect, useState } from "react";
import {
  CloudRain,
  Sun,
  Snowflake,
  CloudSun,
  History,
  ChevronRight,
  Clock3,
  CookingPot,
  CakeSlice,
  Salad,
  Soup,
} from "lucide-react";
import type { Recommendations } from "../src/contracts";
import type { CityWeather } from "../src/weather";
import { indiaMeal } from "../src/meal";
import { human, price, request, type Data, type Dish } from "./api";

const conditions = [
  ["any", "Any", CloudSun],
  ["rainy", "Rainy", CloudRain],
  ["hot", "Hot", Sun],
  ["cool", "Cool", Snowflake],
] as const;

function FoodSymbol({ name }: { name: string }) {
  const Icon = /custard|rasmalai|chikki|jamun|brownie/i.test(name)
    ? CakeSlice
    : /salad|sprouts|bhel/i.test(name)
      ? Salad
      : /sambar|noodles|curry|dal/i.test(name)
        ? Soup
        : CookingPot;
  return (
    <span className="foodSymbol" aria-hidden>
      <Icon size={24} strokeWidth={1.6} />
    </span>
  );
}

export function Suggestions({
  data,
  inspect,
  token,
}: {
  data: Data;
  inspect: (d: Dish) => void;
  token: string;
}) {
  const [meal, pickMeal] = useState("auto");
  const [currentMeal, setCurrentMeal] = useState(() => indiaMeal());
  const [history, personalize] = useState(false);
  const [weather, setWeather] = useState<Recommendations["weather"]>();
  const [live, setLive] = useState<CityWeather>();
  const [checking, check] = useState(false);
  const [notice, warn] = useState("");
  const [options, setOptions] = useState<Recommendations>();
  const [error, fail] = useState("");
  const city = data.profile.city;
  const version = data.cart.version;
  const [refresh, reload] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setCurrentMeal(indiaMeal()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!live) return;
    const timer = setTimeout(
      () => {
        setWeather(undefined);
        setLive(undefined);
        warn("Weather expired. Using meal time only.");
      },
      Math.max(0, Date.parse(live.expires_at) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [live]);
  useEffect(() => {
    let active = true;
    setOptions(undefined);
    fail("");
    request<Recommendations>("recommendations", token, {
      meal: meal === "auto" ? undefined : meal,
      weather,
      use_history: history,
    })
      .then((result) => {
        if (!active) return;
        if (result.city !== city || result.version !== version) {
          fail(
            "Your cart or location changed. Refresh the page for new picks.",
          );
          return;
        }
        setOptions(result);
      })
      .catch((e) => {
        if (active) fail(e.message || "Couldn’t load picks.");
      });
    return () => {
      active = false;
    };
  }, [
    city,
    version,
    token,
    weather,
    meal,
    currentMeal,
    history,
    refresh,
    data.dishes,
  ]);
  async function useWeather() {
    check(true);
    warn("");
    try {
      const current = await request<CityWeather>("weather", token, {});
      if (current.city !== city) throw Error();
      setLive(current);
      setWeather(current.condition);
    } catch {
      setLive(undefined);
      setWeather(undefined);
      warn(
        "City weather unavailable. Pick a condition or continue with meal time.",
      );
    } finally {
      check(false);
    }
  }
  return (
    <section aria-label="Personalized picks" className="tune">
      <div className="tuneControls">
        <select
          aria-label="Meal for suggestions"
          value={meal}
          onChange={(e) => pickMeal(e.target.value)}
        >
          <option value="auto">Now · {human(currentMeal)} (IST)</option>
          {["breakfast", "lunch", "snack", "dinner"].map((m) => (
            <option key={m} value={m}>
              {human(m)}
            </option>
          ))}
        </select>
        <div
          role="group"
          aria-label="Weather preference"
          className="conditions"
        >
          {conditions.map(([code, label, Icon]) => (
            <button
              key={code}
              disabled={checking}
              aria-pressed={!live && (weather ?? "any") === code}
              onClick={() => {
                setLive(undefined);
                warn("");
                setWeather(code === "any" ? undefined : code);
              }}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
        </div>
        <button
          className="pastToggle"
          aria-pressed={history}
          onClick={() => personalize(!history)}
        >
          <History size={16} />
          Use past orders
        </button>
      </div>
      <div className="weatherLine">
        <button className="textbutton" disabled={checking} onClick={useWeather}>
          <CloudSun size={16} />
          {checking
            ? "Checking…"
            : live
              ? "Refresh weather"
              : "Use city weather"}
        </button>
        {live ? (
          <span>
            {city} · {live.temperature}°C · {human(live.condition)} ·{" "}
            {new Date(live.observed_at).toLocaleTimeString("en-IN", {
              hour: "numeric",
              minute: "2-digit",
              timeZone: "Asia/Kolkata",
            })}{" "}
            IST
          </span>
        ) : (
          <span>Uses only the {city} city centre</span>
        )}
        <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
          Open-Meteo
        </a>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error ? (
        <p role="alert">
          {error}{" "}
          <button className="textbutton" onClick={() => reload((n) => n + 1)}>
            Retry
          </button>
        </p>
      ) : !options ? (
        <p role="status">Checking the menu…</p>
      ) : !options.picks.length ? (
        <p>No matching dishes fit the current cart and limits.</p>
      ) : (
        <div className="recGrid">
          {options.picks.map(
            ({
              dish: d,
              restaurant_name,
              cart_total,
              eta_minutes,
              reasons,
            }) => {
              const dish = data.dishes.find(
                (candidate) => candidate.id === d.id,
              );
              return (
                <button
                  className="recChoice"
                  key={d.id}
                  disabled={!dish}
                  onClick={() => dish && inspect(dish)}
                >
                  <FoodSymbol name={d.name} />
                  <span className="recCopy">
                    <b>{d.name}</b>
                    <small>
                      {restaurant_name} · {price(d.price)}
                    </small>
                    <span className="recReasons">{reasons.join(" · ")}</span>
                    <small className="recEta">
                      <Clock3 size={13} />
                      {eta_minutes} min
                      {data.cart.items.length
                        ? " · Cart " + price(cart_total)
                        : ""}
                    </small>
                  </span>
                  <ChevronRight size={17} />
                </button>
              );
            },
          )}
        </div>
      )}
    </section>
  );
}
