// Optional, one-time offline map build. Normal installs use the checked-in files.
// Generalized geography © OpenStreetMap contributors (ODbL), via OpenFreeMap
// and OpenMapTiles. Never reads addresses, customer profiles or order data.
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import { readFile, mkdir, writeFile } from "node:fs/promises";

const restaurants = JSON.parse(await readFile("data/restaurants.json", "utf8"));
const out = "web/public/maps";
await mkdir(out, { recursive: true });
const headers = {
  "User-Agent": "TwiggyGenie-LocalDemo/1.0 (six offline city maps)",
};
let downloaded = 0;
async function get(url) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw Error("Map data unavailable: " + r.status);
  const bytes = new Uint8Array(await r.arrayBuffer());
  downloaded += bytes.length;
  if (downloaded > 49_000_000) throw Error("Offline map size limit reached");
  return bytes;
}
const meta = JSON.parse(
  new TextDecoder().decode(await get("https://tiles.openfreemap.org/planet")),
);
const url = meta.tiles[0];
if (!url.startsWith("https://tiles.openfreemap.org/planet/"))
  throw Error("Unexpected tile provider");
const zoom = 11,
  size = 2 ** zoom;
const longitude = (x) => (360 * x) / size - 180;
const latitude = (y) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size))) * 180) / Math.PI;

function group(layer, type) {
  if (layer === "water") return "water";
  if (layer === "waterway") return "river";
  if (layer === "landcover" && ["wood", "grass"].includes(type)) return "green";
  if (layer === "park") return "green";
  if (
    layer === "landuse" &&
    ["residential", "commercial", "industrial"].includes(type)
  )
    return "urban";
  if (layer === "transportation") {
    if (["motorway", "primary", "trunk"].includes(type)) return "main";
    if (["secondary", "tertiary"].includes(type)) return "street";
    if (type === "rail") return "rail";
  }
}

// Round tile geometry to a shared grid. Point names stay plain text.
for (const city of new Set(restaurants.map((r) => r.city))) {
  const rows = restaurants.filter((r) => r.city === city);
  const mean = (k) => rows.reduce((sum, r) => sum + r[k], 0) / rows.length;
  const centre = { lat: mean("lat"), lng: mean("lng") };
  const west = Math.floor((size * (centre.lng + 180)) / 360) - 1;
  const north =
    Math.floor(
      (size *
        (1 - Math.asinh(Math.tan((centre.lat * Math.PI) / 180)) / Math.PI)) /
        2,
    ) - 1;
  const bounds = [
    [latitude(north + 3), longitude(west)],
    [latitude(north), longitude(west + 3)],
  ];
  const paths = {},
    places = [];
  for (let x = 0; x < 3; x++)
    for (let y = 0; y < 3; y++) {
      const bytes = await get(
        url
          .replace("{z}", zoom)
          .replace("{x}", west + x)
          .replace("{y}", north + y),
      );
      const { layers } = new VectorTile(new Pbf(bytes));
      for (const key of [
        "landuse",
        "park",
        "landcover",
        "water",
        "waterway",
        "transportation",
        "place",
      ]) {
        const layer = layers[key];
        for (let i = 0; i < (layer?.length ?? 0); i++) {
          const f = layer.feature(i),
            p = f.properties;
          if (key === "place") {
            const name = p["name:en"] ?? p.name;
            if (
              !name ||
              !["suburb", "town", "city", "village"].includes(p.class) ||
              name.length > 30
            )
              continue;
            const point = f.loadGeometry()[0][0];
            const a = x + point.x / layer.extent,
              b = y + point.y / layer.extent;
            places.push({ name, rank: p.rank ?? 99, x: a, y: b });
            continue;
          }
          const kind = group(key, p.class);
          if (!kind) continue;
          for (const line of f.loadGeometry()) {
            let last = "",
              d = "";
            for (const point of line) {
              const pair =
                Math.round(1024 * (x + point.x / layer.extent)) +
                "," +
                Math.round(1024 * (y + point.y / layer.extent));
              if (pair === last) continue;
              d += (d ? " " : "M") + pair;
              last = pair;
            }
            if (d.includes(" "))
              paths[kind] = (paths[kind] ?? "") + d + (f.type === 3 ? "Z" : "");
          }
        }
      }
    }
  const labels = [];
  for (const p of places.sort((a, b) => a.rank - b.rank)) {
    if (
      labels.some(
        (q) =>
          q.name === p.name ||
          (Math.abs(q.x - p.x) < 0.2 && Math.abs(q.y - p.y) < 0.08),
      )
    )
      continue;
    labels.push(p);
  }
  const names = labels.map(({ name, x, y }) => [
    name,
    +latitude(north + y).toFixed(5),
    +longitude(west + x).toFixed(5),
  ]);
  const json = JSON.stringify({
    city,
    source: url,
    centre,
    bounds,
    paths,
    names,
  });
  await writeFile(out + "/" + city + ".json", json);
  console.log(city, json.length, "bytes", names.length, "labels");
}
console.log(downloaded, "bytes fetched");
