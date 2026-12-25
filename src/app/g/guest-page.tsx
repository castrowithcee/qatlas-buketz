"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { Notice, Shell } from "@/app/_ui/form";
import {
  GUEST_NAME_MAX_LENGTH,
  normalizeGuestName,
} from "@/lib/boards/guest-rules";
import type { GuestState } from "./guest";
import { guestImages, type GuestImages } from "./guest-images";
import { OpenGuestBoard } from "./open-guest-board";
import { join, leave, NO_NAME, readSession, TOO_LONG } from "./requests";

const TITLE = "Geteiltes Board";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type View =
  | { is: "loading" }
  | { is: "failed"; message: string }
  | { is: "form"; name: string }
  | { is: "open"; guest: GuestState; images: GuestImages }
  /** Whatever the reason. `canRejoin`: this tab still knows the secret of the link. */
  | { is: "ended" | "left"; name: string; canRejoin: boolean };

/** What stands at the address of a link. Only here is it known whether it opens anything. */
export function GuestPage({ linkId }: { linkId: string }) {
  const [view, setView] = useState<View>({ is: "loading" });
  /** Of the link. Nowhere but here, so that neither the address nor the device tells it afterwards. */
  const secret = useRef<string>(null);
  const attempt = useRef(0);

  const open = useCallback(
    (guest: GuestState) =>
      setView({ is: "open", guest, images: guestImages(linkId) }),
    [linkId],
  );

  const begin = useCallback(() => {
    const mine = ++attempt.current;
    const isLink = UUID.test(linkId);
    const asked: ReturnType<typeof readSession> = isLink
      ? readSession(linkId)
      : Promise.resolve({ status: "ended" });
    void asked.then((answer) => {
      if (mine !== attempt.current) return;
      if (answer.status === "ok") open(answer.value);
      else if (answer.status === "refused") {
        setView({ is: "failed", message: answer.message });
      } else if (secret.current && isLink) setView({ is: "form", name: "" });
      else setView({ is: "ended", name: "", canRejoin: false });
    });
  }, [linkId, open]);

  /** Whether the address has brought a secret, which is taken out of it. */
  const takeSecret = useCallback(() => {
    const { hash, pathname } = window.location;
    if (hash.length < 2) return false;
    secret.current = hash.slice(1);
    window.history.replaceState(window.history.state, "", pathname);
    return true;
  }, []);

  const isOpen = view.is === "open";
  useEffect(() => {
    takeSecret();
    begin();
  }, [begin, takeSecret]);
  useEffect(() => {
    // The link opened once more in this tab does not load the page again.
    const listen = () => {
      if (takeSecret() && !isOpen) begin();
    };
    window.addEventListener("hashchange", listen);
    return () => window.removeEventListener("hashchange", listen);
  }, [begin, takeSecret, isOpen]);

  if (view.is === "open") {
    const { guest, images } = view;
    const close = (is: "ended" | "left") => {
      images.forget();
      setView({ is, name: guest.name, canRejoin: secret.current !== null });
    };
    return (
      <OpenGuestBoard
        linkId={linkId}
        guest={guest}
        images={images}
        onEnd={() => close("ended")}
        onLeave={async () => {
          const isLeft = await leave(linkId);
          if (isLeft) close("left");
          return isLeft;
        }}
      />
    );
  }

  const rejoin = "canRejoin" in view && view.canRejoin && (
    <Button
      className="self-start"
      onClick={() => setView({ is: "form", name: view.name })}
    >
      Noch einmal beitreten
    </Button>
  );
  switch (view.is) {
    case "loading":
      return (
        <Shell title={TITLE}>
          <p role="status">Das Board wird geöffnet.</p>
          <noscript>
            Zum Ansehen und Zeichnen braucht dieser Browser JavaScript.
          </noscript>
        </Shell>
      );
    case "failed":
      return (
        <Shell title={TITLE}>
          <Notice tone="error">{view.message}</Notice>
          <Button className="self-start" onClick={begin}>
            Erneut versuchen
          </Button>
        </Shell>
      );
    case "form":
      return (
        <Shell title={TITLE}>
          <JoinForm
            name={view.name}
            onSend={async (name) => {
              const answer = await join(linkId, secret.current ?? "", name);
              if (answer.status === "refused") return answer.message;
              if (answer.status === "ok") open(answer.value);
              else {
                secret.current = null;
                setView({ is: "ended", name: "", canRejoin: false });
              }
            }}
          />
        </Shell>
      );
    case "left":
      return (
        <Shell title="Du hast das Board verlassen">
          <p role="status">
            In diesem Browser ist nichts davon geblieben. Zum Zurückkehren
            brauchst du den Link, den du bekommen hast.
          </p>
          {rejoin}
        </Shell>
      );
    case "ended":
      return (
        <Shell title="Dieser Link öffnet kein Board">
          <div role="alert" className="flex flex-col gap-3">
            <p>
              Er stimmt nicht, ist abgelaufen oder wurde beendet. Vielleicht ist
              auch nur deine Sitzung vorbei.
            </p>
            <p>
              Öffne den Link noch einmal so, wie du ihn bekommen hast. Klappt
              das nicht, bitte um einen neuen.
            </p>
          </div>
          {rejoin}
        </Shell>
      );
  }
}

/** What a guest wants to be called. `onSend` gives what went wrong. */
function JoinForm({
  name,
  onSend,
}: {
  name: string;
  onSend: (name: string) => Promise<string | undefined>;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => input.current?.focus(), []);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const entered = input.current!.value;
    const name = normalizeGuestName(entered);
    if (name === null) {
      setError(
        [...entered.normalize("NFKC").trim()].length > GUEST_NAME_MAX_LENGTH
          ? TOO_LONG
          : NO_NAME,
      );
      return input.current!.focus();
    }
    setBusy(true);
    setError(undefined);
    const message = await onSend(name);
    setBusy(false);
    setError(message);
  }

  return (
    <form onSubmit={send} noValidate className="flex flex-col gap-4 text-sm">
      <p>
        Du brauchst kein Konto. Mit deinem Namen erkennen dich die anderen auf
        dem Board.
      </p>
      <div className="flex flex-col gap-1">
        <label htmlFor={id}>Dein Name</label>
        <input
          id={id}
          ref={input}
          name="name"
          defaultValue={name}
          // The browser would offer it to the next person at this device.
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          className={controlClass}
        />
        <p id={`${id}-hint`} className="text-muted text-[0.8125rem]">
          Er erscheint überall mit dem Zusatz „Gast“ und bleibt im Verlauf des
          Boards bei dem stehen, was du zeichnest.
        </p>
      </div>
      <div id={`${id}-error`} className="empty:hidden">
        {error && <Notice tone="error">{error}</Notice>}
      </div>
      {/* Not disabled while it waits: that would lose the focus. */}
      <Button
        type="submit"
        look="primary"
        aria-busy={busy}
        className="self-start"
      >
        {busy ? "Board wird geöffnet…" : "Zum Board"}
      </Button>
    </form>
  );
}
