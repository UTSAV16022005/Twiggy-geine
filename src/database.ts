import { DatabaseSync } from "node:sqlite";
import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { profile, requireThat, type Profile } from "./contracts.ts";

export const secret = () => randomBytes(32).toString("base64url");
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}

export class Store {
  db: DatabaseSync;
  now: () => number;
  constructor(filename: string, now: () => number = Date.now) {
    this.now = now;
    this.db = new DatabaseSync(filename);
    this.db.exec(`
 PRAGMA foreign_keys=ON;
 PRAGMA busy_timeout=5000;
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT, profile TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 0, constraints_json TEXT NOT NULL DEFAULT '{}'
 ) STRICT;
 CREATE TABLE IF NOT EXISTS sessions (
 digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL
 ) STRICT;
 CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
 CREATE TABLE IF NOT EXISTS chat_limits (
 session TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
 limits TEXT NOT NULL, expires INTEGER NOT NULL
 ) STRICT;
 CREATE INDEX IF NOT EXISTS session_owner ON sessions(user_id);
 CREATE TABLE IF NOT EXISTS group_links (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 digest TEXT UNIQUE NOT NULL, restaurant_id TEXT NOT NULL, expires INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS group_pauses (
 link TEXT PRIMARY KEY REFERENCES group_links(digest) ON DELETE CASCADE
 ) STRICT;
 CREATE TABLE IF NOT EXISTS group_people (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 member TEXT NOT NULL, number INTEGER NOT NULL, nickname TEXT NOT NULL,
 portions TEXT NOT NULL, ready INTEGER NOT NULL CHECK(ready IN (0,1)),
 PRIMARY KEY(user_id,member), UNIQUE(user_id,number)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS cart_items (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, dish_id TEXT NOT NULL,
 quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), PRIMARY KEY(user_id,dish_id)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS previews (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, digest TEXT NOT NULL UNIQUE,
 version INTEGER NOT NULL,total INTEGER NOT NULL,expires INTEGER NOT NULL,second INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created INTEGER NOT NULL, cancelled INTEGER, snapshot TEXT NOT NULL
 ) STRICT;
 CREATE INDEX IF NOT EXISTS order_owner ON orders(user_id,created);
 `);
  }

  // Synchronous critical sections keep reads and writes on the same transaction.
  atomic<T>(action: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private issue(uid: string) {
    const token = secret();
    this.db.prepare("DELETE FROM sessions WHERE expires<=?").run(this.now());
    this.db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(digest(token), uid, this.now() + 86400000);
    return { token };
  }
  create(p: Profile, email: string | null = null, hash: string | null = null) {
    return this.atomic(() => {
      const uid = randomUUID();
      const row = this.db
        .prepare(
          "INSERT INTO users(id,email,password_hash,profile) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING",
        )
        .run(uid, email, hash, JSON.stringify(p));
      requireThat(row.changes, "EMAIL_TAKEN", "Email already registered.");
      return this.issue(uid);
    });
  }
  async signup(email: string, password: string, p: Profile) {
    const salt = secret();
    const key = await derive(password, salt);
    return this.create(p, email, salt + "." + key.toString("base64url"));
  }
  async login(email: string, password: string) {
    const account = this.db
      .prepare("SELECT id,password_hash FROM users WHERE email=?")
      .get(email);
    const [salt, saved] = account
      ? String(account.password_hash).split(".")
      : [secret(), null];
    const key = await derive(password, salt);
    requireThat(
      account && saved && timingSafeEqual(key, Buffer.from(saved, "base64url")),
      "INVALID_LOGIN",
      "Invalid email or password.",
      401,
    );
    return this.issue(String(account.id));
  }
  authenticate(token: string) {
    const session = this.db
      .prepare("SELECT user_id FROM sessions WHERE digest=? AND expires>?")
      .get(digest(token), this.now());
    requireThat(
      session,
      "UNAUTHORIZED",
      "A valid bearer token is required.",
      401,
    );
    return String(session.user_id);
  }
  revoke(token: string) {
    this.db.prepare("DELETE FROM sessions WHERE digest=?").run(digest(token));
  }
  profile(uid: string): Profile {
    const row = this.db
      .prepare("SELECT profile FROM users WHERE id=?")
      .get(uid)!;
    return profile.parse(JSON.parse(String(row.profile)));
  }
  close() {
    this.db.close();
  }
}
