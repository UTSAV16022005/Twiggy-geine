import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { Store } from "../src/database.ts";

test("production web origin can use the backend while unrelated hosts and origins are rejected", async (t) => {
  const store = new Store(":memory:");
  const backend = "food.example.com";
  const frontend = "https://web.example.com";
  const app = createApp(store, "https://" + backend, undefined, frontend);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.close(); store.close(); });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  function guest(host: string, origin: string) {
    return new Promise<number | undefined>((resolve, reject) => {
      request({
        hostname: "127.0.0.1", port, method: "POST", path: "/api/guest",
        headers: { host, origin },
      }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject).end();
    });
  }
  assert.equal(await guest(backend, frontend), 200);
  assert.equal(await guest(backend, "https://" + backend), 200);
  assert.equal(await guest("unrelated.example.com", frontend), 403);
  assert.equal(await guest(backend, "https://web.example.com.other.example.com"), 403);
});
