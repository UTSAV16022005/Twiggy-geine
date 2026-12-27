import { lazy, Suspense, useState } from "react";
import { ArrowLeft, ChevronRight, MapPin, MapPinned, Star } from "lucide-react";
import { distanceKm, type Point } from "../src/geo";
import { price, type Profile, type Dish, type Order } from "./api";

const CityMap = lazy(() => import("./CityMap"));
export function DeliveryPicker({
  profile,
  change,
}: {
  profile: Profile;
  change: (coordinates?: Point) => void;
}) {
  const [open, toggle] = useState(!!profile.coordinates);
  return (
    <div className="locationPicker">
      <button
        type="button"
        className="textbutton"
        onClick={() => toggle(!open)}
        aria-expanded={open}
      >
        <MapPinned size={17} />
        {open
          ? "Hide map"
          : profile.coordinates
            ? "Edit delivery pin"
            : "Choose delivery pin"}
      </button>
      {open && (
        <>
          <small>
            Tap to set a pin for delivery estimates. The address is a separate
            label.
          </small>
          <Suspense fallback="Loading map…">
            <CityMap
              city={profile.city}
              destination={profile.coordinates}
              pinned={!!profile.coordinates}
              onPick={change}
            />
          </Suspense>
        </>
      )}
    </div>
  );
}

export function OrderMap({ order }: { order: Order }) {
  const [show, toggle] = useState(false);
  const route = order.route;
  if (!route || order.status === "CANCELLED") return null;
  return (
    <div className="orderMap">
      <button
        type="button"
        className="textbutton"
        aria-expanded={show}
        onClick={() => toggle(!show)}
      >
        <MapPin size={16} />
        {show ? "Hide delivery map" : "View delivery map"}
      </button>
      {show && (
        <>
          <div className="tripLabel">
            <b>{route.restaurant.name}</b> → {order.address}
          </div>
          <Suspense fallback="Loading map…">
            <CityMap
              city={order.city}
              destination={route.destination}
              pinned={route.pinned}
              selected="pickup"
              inTransitSinceOrder={
                order.status === "OUT_FOR_DELIVERY"
                  ? order.created_at
                  : undefined
              }
              pins={[{ ...route.restaurant, id: "pickup" }]}
            />
          </Suspense>
          <small>
            Simulated delivery · {order.eta_minutes} min at checkout.{" "}
            {order.status === "OUT_FOR_DELIVERY"
              ? "Green marks simulated progress along a straight line."
              : "The line shows straight-line distance."}
          </small>
        </>
      )}
    </div>
  );
}

type MapResults = {
  dishes: Dish[];
  profile: Profile;
  inspect: (dish: Dish) => void;
  sort: string;
};
export function MapResults({ dishes, profile, inspect, sort }: MapResults) {
  const [selected, select] = useState<string>();
  const [centre, setCentre] = useState<Point>();
  const origin = profile.coordinates ?? centre;
  const groups = new Map<string, Dish[]>();
  for (const d of dishes) {
    const group = groups.get(d.restaurant.id) ?? [];
    group.push(d);
    groups.set(d.restaurant.id, group);
  }
  const list = Array.from(groups.values(), (items) => {
    const restaurant = items[0].restaurant;
    const eta = Math.min(...items.map((d) => d.eta_minutes));
    const cost = Math.min(...items.map((d) => d.price));
    const distance = origin ? distanceKm(origin, restaurant) : 0;
    const score =
      sort === "Price"
        ? cost
        : sort === "Fastest"
          ? eta
          : sort === "Rating"
            ? -restaurant.rating
            : distance;
    return { restaurant, items, eta, cost, distance, score };
  }).sort(
    (a, b) =>
      a.score - b.score || a.restaurant.id.localeCompare(b.restaurant.id),
  );
  const active = list.find((g) => g.restaurant.id === selected);
  const menu = active?.items
    .slice()
    .sort((a, b) =>
      sort === "Price"
        ? a.price - b.price
        : sort === "Fastest"
          ? a.eta_minutes - b.eta_minutes
          : b.rating - a.rating,
    );
  return (
    <section className="mapResults" aria-label="Restaurant map">
      <div>
        <Suspense fallback="Loading map…">
          <CityMap
            city={profile.city}
            destination={profile.coordinates}
            pinned={!!profile.coordinates}
            pins={list.map((g) => g.restaurant)}
            selected={active?.restaurant.id}
            onSelect={select}
            onCentre={setCentre}
          />
        </Suspense>
      </div>
      <div className="mapRail">
        {active ? (
          <div className="railHeading" aria-live="polite">
            <button
              type="button"
              className="textbutton"
              onClick={() => select(undefined)}
            >
              <ArrowLeft size={15} />
              All restaurants
            </button>
            <h3>{active.restaurant.name}</h3>
            <small>
              {active.restaurant.cuisine} ·{" "}
              {origin && active.distance.toFixed(1) + " km · "}
              {active.restaurant.rating.toFixed(1)} ★
            </small>
          </div>
        ) : (
          <div className="railHeading">
            <h3>
              {list.length} {list.length === 1 ? "restaurant" : "restaurants"}
            </h3>
            <small>
              {origin && sort === "Recommended" ? "Nearest first · " : ""}
              {profile.coordinates ? "From your pin" : "From city reference"} ·
              Direct distances
            </small>
          </div>
        )}
        <div className="mapChoices" key={active?.restaurant.id ?? "all"}>
          {menu
            ? menu.map((d) => (
                <button
                  key={d.id}
                  onClick={() => inspect(d)}
                  className="mapChoice"
                  aria-label={"Details for " + d.name}
                >
                  <span className="grow">
                    <b>{d.name}</b>
                    <small>
                      {d.eta_minutes} min ·{" "}
                      {d.veg_type === "nonveg"
                        ? "Non-veg"
                        : d.veg_type === "egg"
                          ? "Egg"
                          : "Veg"}
                    </small>
                  </span>
                  <b>{price(d.price)}</b>
                  <ChevronRight size={16} />
                </button>
              ))
            : list.map(({ restaurant: r, distance, cost, eta }, i) => (
                <button
                  key={r.id}
                  className="mapChoice"
                  onClick={() => select(r.id)}
                >
                  <span className="mapNumber">{i + 1}</span>
                  <span className="grow">
                    <b>{r.name}</b>
                    <small>
                      {r.cuisine}
                      {origin && " · " + distance.toFixed(1) + " km"}
                    </small>
                    <small>
                      From {price(cost)} · Fastest {eta} min
                    </small>
                  </span>
                  <span className="mapRating">
                    <Star size={12} fill="currentColor" />
                    {r.rating.toFixed(1)}
                  </span>
                </button>
              ))}
        </div>
      </div>
    </section>
  );
}
