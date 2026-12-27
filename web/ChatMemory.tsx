import { useState, useRef, useEffect } from "react";
import { BrainCircuit, ChevronDown, ShieldCheck } from "lucide-react";
import { diets, price, type Data, type Reply } from "./api";
import "./memory.css";

export function ChatMemory({
  reply,
  data,
  busy,
  send,
}: {
  reply: Reply;
  data: Data;
  busy: boolean;
  send: (message: string) => void;
}) {
  const snapshot = reply.memory;
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState("");
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  if (!snapshot) return null;
  const filters = [
    ...new Set([
      ...data.profile.allergens,
      ...data.cart.exclude_allergens,
      ...snapshot.exclusions,
    ]),
  ].map((x) => x.replaceAll("_", " "));
  const { topic, cap, unresolved, pending } = snapshot;
  const locked =
    busy ||
    unresolved ||
    pending.length > 0 ||
    !!data.cart.sharing_until ||
    !!data.cart.items.length;
  const summary = [
    filters.length ? "Excluding " + filters.join(", ") : "",
    cap != null ? price(cap) + " limit" : "",
    topic ? topic[0].toUpperCase() + topic.slice(1) : "",
  ].filter(Boolean);
  const heat =
    snapshot.maxSpice !== undefined
      ? "Up to " + snapshot.maxSpice + "/5"
      : snapshot.minSpice !== undefined
        ? "At least " + snapshot.minSpice + "/5"
        : "Any";
  return (
    <section ref={panel} className="chatMemory" aria-label="Chat memory">
      <button
        type="button"
        className="memoryToggle"
        aria-expanded={open}
        aria-controls="memory-panel"
        onClick={() => setOpen(!open)}
      >
        <BrainCircuit size={18} aria-hidden="true" />
        <strong>Memory</strong>
        <span>
          {unresolved
            ? "Unverified reaction"
            : pending.length
              ? "Check allergen"
              : summary.join(" · ") || "View preferences"}
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div id="memory-panel">
          <div className="memoryProtection">
            <ShieldCheck size={17} aria-hidden="true" />
            <div>
              <b>Food exclusions</b>
              <div>{filters.length ? filters.join(", ") : "None recorded"}</div>
              {unresolved && (
                <strong>Unverified reaction. Checkout is blocked.</strong>
              )}
              {pending.length > 0 && (
                <strong>
                  Please confirm {pending.join(", ").replaceAll("_", " ")} in
                  chat.
                </strong>
              )}
            </div>
          </div>
          <dl>
            <div>
              <dt>Chat limit</dt>
              <dd>{cap == null ? "Not set" : price(cap)}</dd>
            </div>
            <div>
              <dt>Profile budget</dt>
              <dd>{price(data.profile.budget)}</dd>
            </div>
            <div>
              <dt>Diet</dt>
              <dd>{diets[snapshot.diet ?? data.cart.diet]}</dd>
            </div>
            <div>
              <dt>Spice</dt>
              <dd>{heat}</dd>
            </div>
            <div>
              <dt>Last topic</dt>
              <dd>{topic ?? "None"}</dd>
            </div>
            <div>
              <dt>Saved options</dt>
              <dd>{snapshot.options}</dd>
            </div>
          </dl>
          {data.cart.max_total != null && (
            <p>
              Cart limit {price(data.cart.max_total)}. The lower limit applies.
            </p>
          )}
          {snapshot.resumed && (
            <p>The local LSTM used the previous topic for this suggestion.</p>
          )}
          {!locked && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!/^[1-9]\d{0,7}$/.test(limit)) return;
                send("Change chat limit to ₹" + limit);
                setLimit("");
                setOpen(false);
              }}
            >
              <label htmlFor="memory-cap">New chat limit (₹)</label>
              <div>
                <input
                  id="memory-cap"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={10000000}
                  step={1}
                  required
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  placeholder={String(cap ?? data.profile.budget)}
                />
                <button
                  className="outline"
                  type="submit"
                  disabled={busy || !limit}
                >
                  Set limit
                </button>
              </div>
            </form>
          )}
          {locked && !!data.cart.items.length && (
            <p>You can change the chat limit when your cart is empty.</p>
          )}
          {topic && !unresolved && !pending.length && (
            <button
              disabled={busy}
              className="memoryRetry"
              type="button"
              onClick={() => {
                setOpen(false);
                send("What fits now?");
              }}
            >
              Find matching options
            </button>
          )}
          <small>
            Based on the last reply. Chat memory expires after 30 minutes of
            inactivity. New chat clears chat preferences. Profile and cart
            restrictions still apply.
          </small>
        </div>
      )}
    </section>
  );
}
