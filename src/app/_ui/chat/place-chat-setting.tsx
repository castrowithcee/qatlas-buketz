"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "../button";
import { Notice } from "../form";
import { chatApi } from "./api";
import { channelProblem } from "./chat-text";

const WORDS = {
  project: { the: "das Projekt", in: "im Projekt", of: "des Projekts" },
  teamspace: { the: "den Teamspace", in: "im Teamspace", of: "des Teamspace" },
};

/** Switches the chat channel of a place on and off, for whoever may. */
export function PlaceChatSetting({
  workspaceId,
  place,
  archived,
  on,
  wasOn,
}: {
  workspaceId: string;
  place: { kind: "project" | "teamspace"; id: string };
  archived: boolean;
  on: boolean;
  /** There are messages that switching on brings back. */
  wasOn: boolean;
}) {
  const router = useRouter();
  const [isSending, setSending] = useState(false);
  const [isRefreshing, startRefresh] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const words = WORDS[place.kind];
  if (archived && !on) return null;

  async function change() {
    setSending(true);
    setProblem(null);
    try {
      await chatApi(workspaceId).switchPlace(place, !on);
      startRefresh(() => router.refresh());
    } catch (error) {
      setProblem(
        channelProblem(error, "Der Chat lässt sich hier nicht ändern."),
      );
    }
    setSending(false);
  }

  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-[0.9375rem] font-semibold">Chat</h2>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p
          aria-live="polite"
          className="text-muted min-w-0 flex-1 basis-60 text-sm"
        >
          {on
            ? `Der Chat ist an. Alle, die ${words.the} sehen, lesen mit, auch Gäste. Beim Ausschalten geht nichts verloren: Beim nächsten Einschalten sind alle Nachrichten wieder da.`
            : `Der Chat ist aus. Eingeschaltet liest jeder mit, der ${words.the} sieht, auch Gäste. Schreiben darf, wer ${words.in} kommentieren darf.${wasOn ? " Die bisherigen Nachrichten kommen zurück." : ""}`}
        </p>
        <Button
          disabled={isSending || isRefreshing}
          onClick={() => void change()}
        >
          {on ? "Chat ausschalten" : "Chat einschalten"}
        </Button>
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
    </section>
  );
}
