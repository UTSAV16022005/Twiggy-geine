import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./maps.css";
import { Crosshair, MapPin, RotateCcw } from "lucide-react";
import { distanceKm, simulatedPosition, type Point } from "../src/geo";
import type { Profile } from "./api";

type Atlas = {
  city: string;
  centre: Point;
  bounds: L.LatLngBoundsLiteral;
  paths: Record<string, string>;
  names: [string, number, number][];
};
type Pin = Point & { name: string; id: string };
type Props = {
  city: Profile["city"];
  destination?: Point;
  pinned: boolean;
  pins?: Pin[];
  selected?: string;
  inTransitSinceOrder?: string;
  onSelect?: (id: string) => void;
  onCentre?: (centre: Point) => void;
  onPick?: (point?: Point) => void;
};
const cities = new Map<string, Promise<Atlas>>();
function load(city: string) {
  let next = cities.get(city);
  if (!next) {
    next = fetch("/maps/" + city + ".json").then(async (r) => {
      if (!r.ok) throw Error();
      const a: Atlas = await r.json();
      if (a.city !== city) throw Error();
      return a;
    });
    cities.set(city, next);
    next.catch(() => cities.delete(city));
  }
  return next;
}

const credit =
  '<a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> · <a href="https://openmaptiles.org/" target="_blank" rel="noreferrer">© OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a>';
function paint(map: L.Map, atlas: Atlas) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 3072 3072");
  svg.setAttribute("preserveAspectRatio", "none");
  for (const key of [
    "urban",
    "green",
    "water",
    "river",
    "rail",
    "street",
    "main",
    "mainCore",
  ]) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute(
      "d",
      atlas.paths[key === "mainCore" ? "main" : key] ?? "",
    );
    path.setAttribute("vector-effect", "non-scaling-stroke");
    path.setAttribute("class", "geo-" + key);
    svg.appendChild(path);
  }
  L.svgOverlay(svg, atlas.bounds, { attribution: credit }).addTo(map);
  const pane = map.createPane("areaLabels");
  pane.style.zIndex = "420";
  pane.style.pointerEvents = "none";
  const labels = L.layerGroup().addTo(map);
  function drawLabels() {
    labels.clearLayers();
    const occupied: L.Bounds[] = [];
    const visible = map.getBounds().pad(0.15);
    for (const [name, lat, lng] of atlas.names) {
      if (!visible.contains([lat, lng])) continue;
      const centre = map.latLngToContainerPoint([lat, lng]);
      const pad = L.point(15 + name.length * 3.7, 20);
      const box = L.bounds(centre.subtract(pad), centre.add(pad));
      if (occupied.some((other) => other.intersects(box))) continue;
      occupied.push(box);
      const el = document.createElement("span");
      el.textContent = name;
      const icon = L.divIcon({
        className: "areaName",
        html: el,
        iconSize: [0, 0],
      });
      L.marker([lat, lng], {
        icon,
        pane: "areaLabels",
        interactive: false,
        keyboard: false,
      }).addTo(labels);
    }
  }
  map.on("moveend", drawLabels);
  drawLabels();
}

function marker(
  point: Point,
  label: string,
  kind: string,
  text: string,
  click?: () => void,
) {
  const icon = L.divIcon({
    className: "geoPin " + kind,
    html: text,
    iconSize: [30, 30],
  });
  const pin = L.marker(point, {
    icon,
    title: label,
    keyboard: !!click,
    interactive: !!click,
    zIndexOffset: kind === "active" ? 2000 : kind === "geoHome" ? 1000 : 0,
  });
  if (click) {
    pin.on("add", () => pin.getElement()?.setAttribute("aria-label", label));
    pin.on("click", click);
    pin.on("keydown", (e) => {
      if (["Enter", " "].includes(e.originalEvent.key)) {
        L.DomEvent.stop(e.originalEvent);
        click();
      }
    });
  }
  return pin;
}
// Cluster only at the current zoom. A list selection always focuses the
// original coordinate, even for two restaurants with overlapping symbols.
function restaurantMarkers(
  map: L.Map,
  pins: Pin[],
  select: (id: string) => void,
) {
  const group = L.layerGroup().addTo(map);
  function draw() {
    group.clearLayers();
    const clusters: number[][] = [];
    pins.forEach((p, i) => {
      const position = map.latLngToLayerPoint(p);
      const match = clusters.find((ids) =>
        ids.some(
          (id) => map.latLngToLayerPoint(pins[id]).distanceTo(position) < 31,
        ),
      );
      if (match && map.getZoom() < map.getMaxZoom()) match.push(i);
      else clusters.push([i]);
    });
    for (const ids of clusters) {
      const p = pins[ids[0]];
      if (ids.length === 1)
        marker(p, p.name, "restaurant", String(ids[0] + 1), () =>
          select(p.id),
        ).addTo(group);
      else {
        const bounds = L.latLngBounds(ids.map((id) => pins[id]));
        marker(
          bounds.getCenter(),
          "Zoom to " + ids.length + " restaurants",
          "cluster",
          ids.length + "×",
          () => map.fitBounds(bounds, { padding: [65, 65] }),
        ).addTo(group);
      }
    }
  }
  map.on("zoomend", draw);
  draw();
  return () => {
    map.off("zoomend", draw);
    group.remove();
  };
}
const empty: Pin[] = [];
export default function CityMap({
  city,
  destination,
  pinned,
  pins = empty,
  selected,
  inTransitSinceOrder,
  onSelect,
  onPick,
  onCentre,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [base, setBase] = useState<{ map: L.Map; atlas: Atlas }>();
  const [failed, fail] = useState(false);
  const [query, search] = useState("");
  const picker = !!onPick;
  const onTap = useRef(onPick);
  onTap.current = onPick;
  useEffect(() => {
    let alive = true;
    let map: L.Map | undefined;
    let observer: ResizeObserver | undefined;
    load(city)
      .then((atlas) => {
        if (!alive || !container.current) return;
        map = L.map(container.current, {
          zoomSnap: 0.25,
          minZoom: 10,
          maxZoom: 14,
          scrollWheelZoom: false,
          attributionControl: false,
          maxBounds: atlas.bounds,
          maxBoundsViscosity: 1,
          doubleClickZoom: !picker,
        });
        map.setView(atlas.centre, 12);
        L.control.attribution({ prefix: false }).addTo(map);
        L.control.scale({ imperial: false, maxWidth: 70 }).addTo(map);
        paint(map, atlas);
        if (picker)
          map.on("click", (e) =>
            onTap.current?.({
              lat: +e.latlng.lat.toFixed(5),
              lng: +e.latlng.lng.toFixed(5),
            }),
          );
        observer = new ResizeObserver(() =>
          map?.invalidateSize({ pan: false }),
        );
        observer.observe(container.current);
        onCentre?.(atlas.centre);
        setBase({ map, atlas });
      })
      .catch(() => {
        if (alive) fail(true);
      });
    return () => {
      alive = false;
      observer?.disconnect();
      map?.remove();
    };
  }, [city, picker]);
  const home = destination ?? base?.atlas.centre;
  const active = pins.find((p) => p.id === selected);
  const outside =
    base && home && !L.latLngBounds(base.atlas.bounds).contains(home);
  function fit() {
    if (!base || !home || outside) return;
    const focus = active ? [active] : pins;
    if (!focus.length) base.map.setView(home, 12, { animate: false });
    else
      base.map.fitBounds(L.latLngBounds([home, ...focus]), {
        padding: [42, 48],
        maxZoom: 13,
        animate: false,
      });
  }
  const focusKey = active?.id ?? pins.map((p) => p.id).join(",");
  // A saved pin change reframes Explore. While picking a pin keep the user's zoom.
  const savedLocation = picker ? "" : home?.lat + "," + home?.lng;
  useEffect(() => {
    fit();
  }, [base, focusKey, city, savedLocation]);
  useEffect(() => {
    if (!base || !home || outside) return;
    const group = L.layerGroup().addTo(base.map);
    if (active)
      L.polyline([active, home], {
        color: "#c94b1d",
        weight: 3,
        dashArray: "6 7",
        interactive: false,
      }).addTo(group);
    marker(
      home,
      pinned ? "Delivery pin" : "City reference point",
      "geoHome",
      "",
    ).addTo(group);
    if (active)
      marker(
        active,
        active.name,
        "active",
        String(pins.indexOf(active) + 1),
      ).addTo(group);
    const clear =
      !active && onSelect
        ? restaurantMarkers(base.map, pins, onSelect)
        : undefined;
    return () => {
      clear?.();
      group.remove();
    };
  }, [base, pins, home, active, onSelect, outside, pinned]);
  useEffect(() => {
    if (!base || !home || outside || !active || !inTransitSinceOrder) return;
    const position = () =>
      simulatedPosition(
        active,
        home,
        Date.now() - Date.parse(inTransitSinceOrder),
      );
    const rider = marker(position(), "Simulated courier", "courier", "").addTo(
      base.map,
    );
    const direction = base.map.project(home).subtract(base.map.project(active));
    rider
      .getElement()
      ?.style.setProperty(
        "--heading",
        Math.atan2(direction.y, direction.x) + "rad",
      );
    const timer = setInterval(() => rider.setLatLng(position()), 1000);
    return () => {
      clearInterval(timer);
      rider.remove();
    };
  }, [base, home, outside, active, inTransitSinceOrder]);
  const results =
    query.trim() && base
      ? base.atlas.names
          .filter(([name]) =>
            name.toLowerCase().includes(query.toLowerCase().trim()),
          )
          .slice(0, 5)
      : [];
  return (
    <div className="cityMap">
      {picker && base && (
        <div className="areaSearch">
          <input
            type="search"
            placeholder="Find a mapped area"
            aria-label="Find a mapped area"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
          {query.trim() && (
            <div className="areaOptions">
              {results.length ? (
                results.map(([name, lat, lng]) => (
                  <button
                    type="button"
                    key={name}
                    onClick={() => {
                      onPick({ lat, lng });
                      base.map.setView([lat, lng], 13);
                      search("");
                    }}
                  >
                    <MapPin size={14} />
                    {name}
                  </button>
                ))
              ) : (
                <small>No local match. Tap the map to choose a point.</small>
              )}
            </div>
          )}
        </div>
      )}
      <div className="mapFrame">
        <div
          className={picker ? "atlas picking" : "atlas"}
          aria-label={city + " map"}
          role="region"
          ref={container}
        />
        {base && !outside && (
          <button
            type="button"
            className="refit"
            aria-label="Recenter map"
            onClick={fit}
          >
            <Crosshair size={18} />
          </button>
        )}
        {(!base || outside || failed) && (
          <div className="mapNotice" role="status">
            {failed
              ? "City map unavailable."
              : outside
                ? "Saved point is outside this local map."
                : "Loading " + city + "…"}
          </div>
        )}
      </div>
      {base && home && (
        <div className="geoLegend">
          <span>
            <i />
            {pinned ? "Delivery pin" : "City reference"}
          </span>
          {active && (
            <span>
              {active.name} · {distanceKm(home, active).toFixed(1)} km
            </span>
          )}
          {!active && onSelect && <span>Tap a pin for the menu</span>}
          {picker && (
            <span>
              {home.lat.toFixed(4)}, {home.lng.toFixed(4)}
            </span>
          )}
        </div>
      )}
      {picker && base && (
        <div className="pickActions">
          <button
            type="button"
            className="textbutton"
            onClick={() => {
              const { lat, lng } = base.map.getCenter();
              onPick({ lat: +lat.toFixed(5), lng: +lng.toFixed(5) });
            }}
          >
            Use map centre
          </button>
          {pinned && (
            <button
              type="button"
              className="textbutton"
              onClick={() => {
                onPick(undefined);
                base.map.setView(base.atlas.centre, 12);
              }}
            >
              <RotateCcw size={13} />
              Reset pin
            </button>
          )}
        </div>
      )}
    </div>
  );
}
