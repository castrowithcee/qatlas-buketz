"use client";

import { startTransition, useActionState, useState } from "react";
import type { CalendarFeed } from "@/lib/calendars/feed";
import { Button } from "@/app/_ui/button";
import { Check } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { copyText } from "@/app/_ui/copy-link";
import { Notice, SubmitButton } from "@/app/_ui/form";
import {
  disableCalendarFeedAction,
  enableCalendarFeedAction,
  renewCalendarFeedAction,
  saveCalendarSelectionAction,
} from "./actions";

const ASKED = {
  renew: {
    title: "Adresse erneuern?",
    confirm: "Erneuern",
    follows:
      "Die bisherige Adresse zeigt sofort nichts mehr. Trage die neue in deinem Kalender ein.",
    run: renewCalendarFeedAction,
  },
  off: {
    title: "Adresse ausschalten?",
    confirm: "Ausschalten",
    follows: "Die Adresse zeigt sofort nichts mehr.",
    run: disableCalendarFeedAction,
  },
};

function Address({ address }: { address: string }) {
  const [copied, setCopied] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  return (
    <div className="flex flex-col items-start gap-2">
      <code
        data-testid="calendar-address"
        className="border-control rounded-box block max-w-full border p-3 text-sm break-all select-all"
      >
        {address}
      </code>
      <Button
        onClick={async () =>
          setCopied(await copyText(address, "Adresse kopiert."))
        }
        className="noscript:hidden"
      >
        Kopieren
      </Button>
      {copied && <Notice tone={copied.tone}>{copied.text}</Notice>}
    </div>
  );
}

function Selection({
  feed,
  workspaces,
}: {
  feed: NonNullable<CalendarFeed["feed"]>;
  workspaces: CalendarFeed["workspaces"];
}) {
  const [state, action, pending] = useActionState(
    saveCalendarSelectionAction,
    null,
  );
  return (
    <form
      action={action}
      // The action of a form resets it, which would show what was stored before.
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(() => action(form));
      }}
      className="flex flex-col items-start gap-3"
    >
      <fieldset className="flex min-w-0 flex-col">
        <legend className="mb-1 text-sm font-semibold">Workspaces</legend>
        {workspaces.map(({ id, name, included }) => (
          <Check key={id} name="workspace" value={id} defaultChecked={included}>
            {name}
          </Check>
        ))}
      </fieldset>
      <Check name="watched" defaultChecked={feed.includeWatched}>
        Auch Aufgaben zeigen, die ich beobachte
      </Check>
      <SubmitButton busy={pending}>Speichern</SubmitButton>
      {state && <Notice>{state.message}</Notice>}
    </form>
  );
}

export function CalendarSubscription({ feed, workspaces }: CalendarFeed) {
  const [asked, setAsked] = useState<keyof typeof ASKED | null>(null);
  if (!feed) {
    return (
      <form action={enableCalendarFeedAction}>
        <Button type="submit" look="primary">
          Adresse erstellen
        </Button>
      </form>
    );
  }
  const question = asked && ASKED[asked];
  return (
    <div className="flex flex-col gap-5">
      {feed.address ? (
        <Address key={feed.address} address={feed.address} />
      ) : (
        <Notice tone="error">
          Die Adresse lässt sich nicht mehr anzeigen. Erneuere sie.
        </Notice>
      )}
      <div className="flex flex-col gap-2">
        <p className="text-muted text-sm">
          Jeder, der die Adresse kennt, sieht diese Termine. Google aktualisiert
          Abos nur alle paar Stunden.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setAsked("renew")}>Erneuern</Button>
          <Button look="danger" onClick={() => setAsked("off")}>
            Ausschalten
          </Button>
        </div>
      </div>
      <Selection feed={feed} workspaces={workspaces} />
      {question && (
        <ConfirmSheet
          title={question.title}
          confirm={question.confirm}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            startTransition(question.run);
          }}
        >
          {question.follows}
        </ConfirmSheet>
      )}
    </div>
  );
}
