import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Clock3,
  Plus,
  ShoppingCart,
  TriangleAlert,
  Volume2,
  Square,
} from "lucide-react";
import { translation, speechLocale, type Language } from "../src/languages";
import { price, human, type Data, type Exchange, type Reply } from "./api";
import { OrderCard, Summary } from "./panels";
import { ChatMemory } from "./ChatMemory";
import { Photo } from "./food";
export type Active = { prompt: string; text: string; tool?: string };
const approval = {
  suggestion: "Add to cart",
  preview: "Place order",
  confirm_again: "Confirm again",
  confirm_cancel: "Yes, cancel order",
};
// The dish card already identifies the item and portion count. Keep the
// full standalone message for voice, API clients and the streaming reply.
function displayMessage(reply: Reply) {
  if (!reply.offer || !reply.offerInfo) return reply.message;
  const item = reply.offerInfo.quantity + " × " + reply.offer.name + " from ";
  return reply.message.replace(item, "This option from ");
}
export function Thread({
  history,
  pending,
  data,
  send,
  reset,
  busy,
}: {
  history: Exchange[];
  pending?: Active;
  data: Data;
  send: (text: string) => void;
  reset: () => void;
  busy: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  const expires = history.at(-1)?.reply.expires_at;
  const [expired, setExpired] = useState<string>();
  useEffect(() => {
    if (!expires) return;
    const remaining = Date.parse(expires) - Date.now();
    const timer = setTimeout(() => setExpired(expires), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [expires]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [history, pending]);
  return (
    <div className="thread">
      <div className="sectionhead">
        <h2>Chat with Genie</h2>
        <button className="outline" disabled={busy} onClick={reset}>
          <Plus size={16} />
          New chat
        </button>
      </div>
      <div role="log" aria-live="polite">
        {history.map(({ prompt, reply }, i) => {
          const t = translation(reply.language);
          const action =
            reply.state in approval
              ? (reply.state as keyof typeof approval)
              : undefined;
          const current = i === history.length - 1 && !pending;
          const order =
            reply.state === "placed"
              ? data.orders.find((o) => o.order_id === reply.order_id)
              : undefined;
          const preview =
            reply.state === "preview" || reply.state === "confirm_again";
          const cart = preview ? reply.cart : undefined;
          const offerInfo = reply.offerInfo;
          const alternative = offerInfo?.alternative;
          const changedOffer =
            current && offerInfo && offerInfo.version !== data.cart.version;
          const stale =
            current &&
            cart &&
            (cart.version !== data.cart.version
              ? "Cart changed"
              : expires && expired === expires
                ? "Preview expired"
                : null);
          return (
            <div className="exchange" key={reply.turn_id}>
              <p className="mine">{prompt}</p>
              <div className="genieReply">
                <img alt="Genie" src="/genie.svg" />
                <div className="grow">
                  <div className="replyTools">
                    <Trace reply={reply} />
                    {current &&
                      window.speechSynthesis &&
                      window.SpeechSynthesisUtterance && (
                        <ReadReply
                          language={reply.language ?? "en"}
                          message={reply.message}
                        />
                      )}
                  </div>
                  {cart ? (
                    <>
                      <Summary
                        cart={cart}
                        restaurant={
                          data.dishes.find(
                            (d) => d.restaurant.id === cart.restaurant_id,
                          )?.restaurant.name
                        }
                      />
                      {!stale && (
                        <p lang={reply.language}>
                          {reply.message
                            .split(" min. ")
                            .slice(1)
                            .join(" min. ") || reply.message}
                        </p>
                      )}
                    </>
                  ) : (
                    <p lang={reply.language}>{displayMessage(reply)}</p>
                  )}
                  {reply.offer && (
                    <div className="offer row">
                      <Photo name={reply.offer.name} />
                      <div className="grow">
                        {offerInfo?.number && (
                          <small className="offerLabel">
                            {t ? "#" : "Option "}
                            {offerInfo.number}
                          </small>
                        )}
                        {alternative && !t && (
                          <small className="offerLabel">
                            Alternative to {alternative.requested}
                          </small>
                        )}
                        <b>{reply.offer.name}</b>
                        {offerInfo && offerInfo.quantity > 1 && (
                          <small className="offerUnit">
                            {offerInfo.quantity} × {price(reply.offer.price)}
                          </small>
                        )}
                      </div>
                      <div className="offerTotal">
                        <span>
                          <strong>
                            {price(
                              reply.offer.price * (offerInfo?.quantity ?? 1),
                            )}
                          </strong>
                        </span>
                        <small>
                          <Clock3 size={13} aria-hidden />
                          {reply.offer.eta_minutes} min
                        </small>
                      </div>
                    </div>
                  )}
                  {order && (
                    <OrderCard
                      busy={busy}
                      order={order}
                      cancel={(id) => send("Cancel order " + id)}
                    />
                  )}
                  {stale && (
                    <button
                      className="outline"
                      disabled={busy}
                      onClick={() => send("Preview order")}
                    >
                      {stale} · Review again
                    </button>
                  )}
                  {changedOffer && (
                    <p role="status">
                      Your cart changed. Ask for a fresh suggestion.
                    </p>
                  )}
                  {current && !stale && !changedOffer && action && (
                    <div
                      className={
                        reply.state === "suggestion"
                          ? "actions offerActions"
                          : "actions"
                      }
                      lang={reply.language}
                    >
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => send(t?.yes ?? "Yes")}
                      >
                        {reply.state === "suggestion" && (
                          <ShoppingCart size={16} aria-hidden />
                        )}
                        {t?.[action] ??
                          (alternative ? "Add alternative" : approval[action])}
                        {cart ? " · " + price(cart.total) : ""}
                      </button>
                      <button
                        className="outline"
                        disabled={busy}
                        onClick={() => send(t?.no ?? "No")}
                      >
                        {t?.no ?? "No thanks"}
                      </button>
                      {reply.state === "suggestion" && !t && (
                        <button
                          className="outline"
                          disabled={busy}
                          onClick={() => send("Another option")}
                        >
                          Another option
                        </button>
                      )}
                      {reply.state === "suggestion" && (
                        <button
                          className="outline"
                          disabled={busy}
                          onClick={() => send("Something cheaper")}
                        >
                          {t?.cheaper ?? "Something cheaper"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {pending && (
          <>
            <p className="mine">{pending.prompt}</p>
            <div className="genieReply">
              <img src="/genie.svg" alt="Genie" />
              <span>
                {pending.text ||
                  (pending.tool ? human(pending.tool) : "Thinking") + "…"}
              </span>
            </div>
          </>
        )}
        {!pending && history.at(-1)?.reply.memory && (
          <ChatMemory
            reply={history.at(-1)!.reply}
            data={data}
            send={send}
            busy={busy}
          />
        )}
        <div ref={end} />
      </div>
    </div>
  );
}
function ReadReply({
  message,
  language,
}: {
  message: string;
  language: Language;
}) {
  const [reading, setReading] = useState(false);
  const [error, setError] = useState(false);
  const current = useRef<SpeechSynthesisUtterance | undefined>(undefined);
  const stop = () => {
    if (!current.current) return;
    current.current = undefined;
    window.speechSynthesis.cancel();
  };
  useEffect(() => stop, []);
  function toggle() {
    if (reading) {
      stop();
      setReading(false);
      return;
    }
    setError(false);
    const speech = new SpeechSynthesisUtterance(
      message
        .replace(/Order ID [\da-f-]+\./gi, "")
        .replace(
          /₹([\d,]+)/g,
          "$1 " + (translation(language)?.currency ?? "rupees"),
        )
        .replace(/×/g, language === "en" ? "times" : " "),
    );
    speech.lang = speechLocale(language);
    current.current = speech;
    const finish = () => {
      if (current.current === speech) {
        current.current = undefined;
        setReading(false);
      }
    };
    speech.onend = finish;
    speech.onerror = (event) => {
      if (
        current.current === speech &&
        !["interrupted", "canceled"].includes(event.error)
      )
        setError(true);
      finish();
    };
    setReading(true);
    try {
      window.speechSynthesis.speak(speech);
    } catch {
      finish();
      setError(true);
    }
  }
  return (
    <button
      className="readReply"
      type="button"
      onClick={toggle}
      aria-label={reading ? "Stop reading" : "Read reply aloud"}
    >
      {reading ? <Square size={14} /> : <Volume2 size={16} />}
      {reading ? "Stop" : error ? "Retry audio" : "Listen"}
    </button>
  );
}
function Trace({ reply }: { reply: Reply }) {
  if (!reply.trace.length) return null;
  return (
    <details className="trace">
      <summary>
        {reply.trace.length} tool call{reply.trace.length === 1 ? "" : "s"}
        <ChevronDown size={14} />
      </summary>
      {reply.usage?.model && reply.usage.model !== "local" && (
        <div className="row">
          <span>
            {reply.usage.model === "local-fallback"
              ? "Model unavailable · local rules"
              : reply.usage.model}
          </span>
          {reply.usage.input_tokens + reply.usage.output_tokens > 0 && (
            <span>
              {reply.usage.input_tokens + reply.usage.output_tokens} tokens
            </span>
          )}
        </div>
      )}
      {reply.trace.map((t, i) => (
        <div className="row" key={i}>
          {t.ok ? <CheckCircle2 size={14} /> : <TriangleAlert size={14} />}
          <code>{t.name}</code>
          <span>{t.ms} ms</span>
        </div>
      ))}
    </details>
  );
}
