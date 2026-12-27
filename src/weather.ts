import { z } from "zod";
import { cityCentre } from "./catalogue.ts";
import { Problem, type Profile, type weather } from "./contracts.ts";

type City = Profile["city"];
type Condition = z.infer<typeof weather>;
const observation = z.object({
  current: z.object({
    time: z.int().positive(),
    temperature_2m: z.number().min(-60).max(65),
    precipitation: z.number().min(0),
    weather_code: z.int().min(0).max(99),
  }),
});

function condition(c: z.infer<typeof observation>["current"]): Condition {
  if (
    c.precipitation > 0 ||
    (c.weather_code >= 51 && c.weather_code <= 67) ||
    c.weather_code >= 80
  )
    return "rainy";
  if (c.temperature_2m >= 30) return "hot";
  if (c.temperature_2m < 20) return "cool";
  return "mild";
}
type Weather = {
  city: City;
  condition: Condition;
  temperature: number;
  observed_at: string;
  expires_at: string;
};

// Only the six public catalogue centres leave the app. No address, pin,
// bearer, chat text or provider credentials are forwarded.
export function weatherLookup(
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  const cache = new Map<City, { expires: number; result: Promise<Weather> }>();
  return async (city: City): Promise<Weather> => {
    const previous = cache.get(city);
    if (previous && previous.expires > now()) return previous.result;
    const { lat, lng } = cityCentre(city);
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.search = new URLSearchParams({
      latitude: lat.toFixed(2),
      longitude: lng.toFixed(2),
      current: "temperature_2m,precipitation,weather_code",
      timeformat: "unixtime",
    }).toString();
    const expires = now() + 10 * 60_000;
    const result = (async (): Promise<Weather> => {
      try {
        const r = await transport(url, {
          signal: AbortSignal.timeout(4000),
          redirect: "error",
        });
        if (!r.ok) throw Error();
        const { current } = observation.parse(await r.json());
        const time = current.time * 1000;
        if (time < now() - 60 * 60_000 || time > now() + 15 * 60_000)
          throw Error();
        return {
          city,
          condition: condition(current),
          temperature: current.temperature_2m,
          observed_at: new Date(time).toISOString(),
          expires_at: new Date(expires).toISOString(),
        };
      } catch {
        throw new Problem(
          "WEATHER_UNAVAILABLE",
          "City weather is unavailable. Choose a condition or use meal time.",
          503,
        );
      }
    })();
    cache.set(city, { expires, result });
    // Briefly back off if the provider is unavailable.
    result.catch(() => {
      if (cache.get(city)?.result === result)
        cache.set(city, { expires: now() + 30_000, result });
    });
    return result;
  };
}
export type CityWeather = Weather;
