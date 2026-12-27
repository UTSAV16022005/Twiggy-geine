import { mkdirSync } from "node:fs";
import { createApp } from "./app.ts";
import { Store } from "./database.ts";
import { configurePlanner } from "./agent/provider.ts";
const planner = await configurePlanner(process.env);
mkdirSync("data", { recursive: true });
const store = new Store(process.env.DATABASE_FILE ?? "data/twiggy.sqlite");
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
const app = createApp(
  store,
  process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL,
  planner,
  process.env.FRONTEND_ORIGIN,
);
if (process.env.TRUSTED_PROXY)
  app.set("trust proxy", process.env.TRUSTED_PROXY);
const server = app.listen(port, host, () => {
  console.log("Twiggy Genie listening on http://" + host + ":" + port);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    const timeout = setTimeout(() => server.closeAllConnections(), 15000);
    timeout.unref();
    server.close(() => {
      clearTimeout(timeout);
      store.close();
    });
  });
}
