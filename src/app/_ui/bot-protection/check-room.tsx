"use client";

import { useRef, useSyncExternalStore } from "react";
import type { CheckRoom } from "@/lib/bot-protection/check";
import { Button } from "../button";

/**
 * Stands beside the button that sends, and takes no room as long as nobody has to do anything for the proof. Hardly
 * anybody ever has to.
 */
export function BotCheckRoom({
  room: { place, subscribe, isAsking: asksNow, skip },
  isWaiting = false,
}: {
  room: CheckRoom;
  /** Somebody has sent something already and waits for the proof. */
  isWaiting?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const isAsking = useSyncExternalStore(subscribe, asksNow, () => false);
  return (
    <div
      ref={root}
      role={isAsking ? "group" : undefined}
      aria-label={isAsking ? "Schutz vor Bots" : undefined}
      tabIndex={-1}
      className={`flex min-w-0 flex-col items-start outline-none ${isAsking ? "gap-2" : ""} ${isAsking || isWaiting ? "mb-3" : ""}`}
    >
      <p role="status" className="text-sm">
        {isAsking
          ? "Bitte bestätige noch kurz, dass du kein Bot bist."
          : isWaiting
            ? "Einen Moment bitte, gleich geht es weiter."
            : ""}
      </p>
      <div
        ref={place}
        tabIndex={-1}
        className="w-full overflow-x-auto outline-none"
      />
      {isAsking && (
        <Button
          onClick={() => {
            // The button goes with the question.
            root.current!.focus();
            skip();
          }}
        >
          Ohne Cloudflare weiter
        </Button>
      )}
    </div>
  );
}
