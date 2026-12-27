import { CHAT_TTL, Commerce } from "../commerce.ts";
import type { RequestHandler } from "express";
import { digest, type Store } from "../database.ts";
import { requireThat, Problem } from "../contracts.ts";
import { Turn, chatInput, type Conversation } from "./conversation.ts";
import { resolveSpelling } from "./allergens.ts";
import { interpret } from "./language.ts";
import { AgentTools } from "./client.ts";
import type { Planner } from "./intent.ts";

type Session = { memory: Conversation; expires: number };

export function chatHandler(store: Store, planner?: Planner): RequestHandler {
  const sessions = new Map<string, Session>();
  const busy = new Set<string>();
  return async (req, res) => {
    const token =
      /^Bearer ([\w-]+)$/i.exec(req.get("authorization") ?? "")?.[1] ?? "";
    const uid = store.authenticate(token);
    const key = digest(token);
    const now = store.now();
    for (const [id, s] of sessions) if (s.expires <= now) sessions.delete(id);
    const commerce = new Commerce(store, uid, key);
    requireThat(
      !busy.has(uid),
      "TURN_IN_PROGRESS",
      "Wait for the previous response.",
    );
    if (req.method === "DELETE") {
      commerce.setChatLimits({});
      sessions.delete(key);
      res.status(204).end();
      return;
    }
    const body = chatInput.parse(req.body);
    let memory = sessions.get(key)?.memory;
    if (!memory) {
      const saved = commerce.chatLimits();
      memory = {
        diet: saved.diet,
        exclusions: saved.exclude_allergens,
        cap: saved.max_total,
        mildOnly: saved.mildOnly,
        maxSpice: saved.mildOnly ? 1 : undefined,
        unverifiedAllergy: saved.unverifiedAllergy,
        pendingAllergens: saved.pendingAllergens,
      };
    }
    requireThat(
      !body.reply_to || body.reply_to === memory.turn,
      "STALE_REPLY",
      "Reply to the latest message.",
    );
    const streaming = req.get("accept")?.includes("text/event-stream");
    function emit(event: string, value: unknown) {
      if (streaming && !res.destroyed)
        res.write(
          "event: " + event + "\ndata: " + JSON.stringify(value) + "\n\n",
        );
    }
    const tools = new AgentTools(emit);
    busy.add(uid);
    try {
      if (streaming) {
        res.set({
          "Content-Type": "text/event-stream",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders();
      }
      const turn = new Turn(tools, memory, planner, (limits) =>
        commerce.setChatLimits(limits),
      );
      // Correct restriction words before regional translation can drop them.
      const spelling = resolveSpelling(body.message);
      const utterance = interpret(
        spelling.text,
        body.language,
        memory.language,
      );
      memory.language = utterance.language;
      const message = turn.recordConstraints(
        utterance.message,
        body.message,
        spelling,
      );
      await tools.connect(req.socket.localPort!, token);
      const result = await turn.run({ ...body, message }, utterance.uncertain);
      sessions.set(key, { memory, expires: store.now() + CHAT_TTL });
      if (streaming) {
        for (const chunk of result.message.match(/\S+\s*/g) ?? [])
          emit("text", { delta: chunk });
        emit("done", result);
        res.end();
      } else res.json(result);
    } catch {
      // A transport failure must not forget a previously declared allergy.
      memory.pending = undefined;
      sessions.set(key, { memory, expires: store.now() + CHAT_TTL });
      const error = new Problem(
        "CHAT_UNAVAILABLE",
        "Unable to finish this turn. Check your cart and order status before retrying.",
        503,
      );
      if (!streaming) throw error;
      emit("error", { code: error.code, message: error.message });
      res.end();
    } finally {
      busy.delete(uid);
      await tools.close().catch(() => {});
    }
  };
}
