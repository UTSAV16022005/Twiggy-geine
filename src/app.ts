import { guestAction, guestKey } from "./groups.ts";
import { weatherLookup } from "./weather.ts";
import express, { type ErrorRequestHandler, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { Store, digest } from "./database.ts";
import { Commerce } from "./commerce.ts";
import { discover } from "./catalogue.ts";
import { fileURLToPath } from "node:url";
import { Problem, profile, requireThat, orderRequest } from "./contracts.ts";
import { createMcp, tools } from "./tools.ts";
import { chatHandler } from "./agent/chat.ts";
import type { Planner } from "./agent/intent.ts";

const evalProfile = z.object(profile.shape);
const credentials = z.strictObject({
  email: z.email().max(254).toLowerCase(),
  password: z.string().min(10).max(256),
});
const registration = credentials.extend({ profile });
function bearer(req: Request) {
  return /^Bearer ([\w-]+)$/i.exec(req.get("authorization") ?? "")?.[1] ?? "";
}
export function createApp(
  store: Store,
  publicOrigin?: string,
  planner?: Planner,
  frontendOrigin?: string,
) {
  const app = express();
  const publicUrl = publicOrigin ? new URL(publicOrigin) : null;
  const frontend = frontendOrigin ? new URL(frontendOrigin) : null;
  if (frontend && (frontend.protocol !== "https:" || frontendOrigin !== frontend.origin))
    throw new Error("FRONTEND_ORIGIN must be an HTTPS origin with no trailing slash");
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    res.set(
      "Permissions-Policy",
      "camera=(), geolocation=(), microphone=(self)",
    );
    const host = req.host;
    const origin = req.get("origin");
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(req.hostname);
    requireThat(
      local || host === publicUrl?.host || host === frontend?.host,
      "INVALID_HOST",
      "Unrecognized host.",
      403,
    );
    requireThat(
      !origin ||
        origin === publicUrl?.origin ||
        origin === frontend?.origin ||
        (local && origin === "http://" + host),
      "INVALID_ORIGIN",
      "Unrecognized request origin.",
      403,
    );
    next();
  });
  app.use(express.json({ limit: "32kb" }));
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.get("/ready", (_req, res) => {
    try {
      store.db.prepare("SELECT id FROM users LIMIT 1").get();
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });
  app.use(
    express.static(fileURLToPath(new URL("../dist/", import.meta.url)), {
      setHeaders(res) {
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        );
      },
    }),
  );
  const authLimit = rateLimit({
    windowMs: 60000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const evalLimit = rateLimit({
    windowMs: 60000,
    limit: 150,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.post("/api/eval/token", evalLimit, (req, res) => {
    res.json(store.create(evalProfile.parse(req.body)));
  });
  app.post("/api/guest", evalLimit, (_req, res) => {
    res.json(
      store.create({
        city: "Bengaluru",
        diet: "veg",
        budget: 500,
        allergens: [],
      }),
    );
  });
  const chat = chatHandler(store, planner);
  app.delete("/api/chat", chat);
  app.post(
    "/api/chat",
    rateLimit({
      windowMs: 60000,
      limit: 120,
      standardHeaders: true,
      legacyHeaders: false,
    }),
    chat,
  );
  app.post("/api/auth/signup", authLimit, async (req, res) => {
    const { email, password, profile } = registration.parse(req.body);
    res.status(201).json(await store.signup(email, password, profile));
  });
  app.post("/api/auth/login", authLimit, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    res.json(await store.login(email, password));
  });
  const commerce = (req: Request) => {
    const token = bearer(req);
    return new Commerce(store, store.authenticate(token), digest(token));
  };
  const groupLimit = rateLimit({
    windowMs: 60000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.post("/api/group", groupLimit, (req, res) => {
    res.json(commerce(req).share());
  });
  app.delete("/api/group", (req, res) => {
    commerce(req).stopSharing();
    res.status(204).end();
  });
  app.get("/api/cart", (req, res) => res.json(commerce(req).hostCart()));
  app.post("/api/group/pause", (req, res) => {
    const { paused, version } = z
      .strictObject({ paused: z.boolean(), version: z.int().nonnegative() })
      .parse(req.body);
    const owner = commerce(req);
    owner.pause(paused, version);
    res.json(owner.hostCart());
  });
  app.post("/api/group/quantity", (req, res) => {
    const input = z
      .strictObject({
        dish_id: z.string().regex(/^D\d{4}$/),
        quantity: z.int().min(0).max(100),
        version: z.int().nonnegative(),
      })
      .parse(req.body);
    const owner = commerce(req);
    owner.set(input.dish_id, input.quantity, {}, input.version);
    res.json(owner.hostCart());
  });
  for (const action of ["menu", "add", "remove", "ready"]) {
    app.post("/api/group/" + action, groupLimit, (req, res) => {
      const body = z.record(z.string(), z.unknown()).parse(req.body ?? {});
      const input = guestAction.parse({ ...body, action });
      const member = guestKey.optional().parse(req.get("x-member-key"));
      res.json(
        Commerce.group(store, req.get("x-group-key") ?? "", input, member),
      );
    });
  }
  app.post("/api/auth/logout", (req, res) => {
    commerce(req).stopSharing();
    store.revoke(bearer(req));
    res.status(204).end();
  });
  const getWeather = weatherLookup();
  app.post("/api/weather", async (req, res) => {
    const { city } = commerce(req).profile;
    z.strictObject({}).parse(req.body ?? {});
    res.json(await getWeather(city));
  });
  app.get("/api/profile", (req, res) => {
    res.json(commerce(req).profile);
  });
  app.get("/api/discover", (req, res) => {
    res.json(discover(commerce(req).menuProfile));
  });
  app.get("/api/orders", (req, res) => {
    res.json(commerce(req).history());
  });
  app.put("/api/profile", (req, res) => {
    res.json(commerce(req).changeProfile(profile.parse(req.body)));
  });
  app.get("/api/orders/:order_id/events", (req, res) => {
    const { order_id } = orderRequest.parse(req.params);
    const first = commerce(req).track(order_id);
    res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
    let lastStatus = "";
    let heartbeat = Date.now();
    function send(status: string) {
      if (status !== lastStatus) {
        res.write(
          "event: status\ndata: " +
            JSON.stringify({ order_id, status }) +
            "\n\n",
        );
        lastStatus = status;
        if (status === "CANCELLED" || status === "DELIVERED") res.end();
      } else if (Date.now() - heartbeat >= 15000) {
        res.write(": keep-alive\n\n");
        heartbeat = Date.now();
      }
    }
    send(first.status);
    if (res.writableEnded) return;
    const timer = setInterval(() => {
      try {
        send(commerce(req).track(order_id).status);
      } catch {
        res.end();
      }
    }, 1000);
    res.once("close", () => clearInterval(timer));
  });
  for (const tool of tools) {
    app.post("/api" + tool.path, (req, res) => {
      res.json(tool.execute(commerce(req), req.body ?? {}));
    });
  }
  app.post("/mcp", async (req, res) => {
    const server = createMcp(commerce(req));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once("close", () => {
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (req, res) => {
    commerce(req);
    res.set("Allow", "POST").status(405).end();
  });
  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof Problem) {
      if (error.status === 401) res.set("WWW-Authenticate", "Bearer");
      res
        .status(error.status)
        .json({ code: error.code, message: error.message });
    } else if (error instanceof z.ZodError) {
      res.status(400).json({
        code: "INVALID_INPUT",
        issues: error.issues.map((i) => ({
          path: i.path,
          message: i.message,
        })),
      });
    } else if (
      error.type === "entity.parse.failed" ||
      error.type === "entity.too.large"
    ) {
      res.status(error.status).json({ code: "INVALID_BODY" });
    } else {
      console.error("Request failed", error.name);
      res.status(500).json({ code: "INTERNAL_ERROR" });
    }
  };
  app.use(onError);
  return app;
}
