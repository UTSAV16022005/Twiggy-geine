import type { Profile } from "./contracts.ts";
export type Point = NonNullable<Profile["coordinates"]>;

// Straight-line distance in kilometres, shared by map labels and delivery quotes.
export function distanceKm(origin: Point, r: Point) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((origin.lat - r.lat) * rad) / 2) ** 2 +
    Math.cos(origin.lat * rad) *
      Math.cos(r.lat * rad) *
      Math.sin(((origin.lng - r.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)));
}

// The simulator advances one lifecycle stage every 30 seconds.
// Only interpolate during OUT_FOR_DELIVERY, the fourth of five stages.
export const stageMs = 30_000;
export function simulatedPosition(
  from: Point,
  to: Point,
  elapsed: number,
): Point {
  const fraction = Math.min(1, Math.max(0, elapsed / stageMs - 3));
  return {
    lat: from.lat + (to.lat - from.lat) * fraction,
    lng: from.lng + (to.lng - from.lng) * fraction,
  };
}
