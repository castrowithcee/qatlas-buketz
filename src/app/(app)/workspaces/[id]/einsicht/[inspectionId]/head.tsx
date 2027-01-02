"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { endInspectionAction } from "@/app/_ui/inspection/actions";
import { BarLine } from "@/app/_ui/inspection/bars";
import { useInspected } from "./guard";

/** Always in sight: whose area it is, that nothing changes there, until when, and the way to end it. */
export function InspectionHead({
  name,
  until,
}: {
  name: string;
  until: string;
}) {
  const { inspectionId, end: takeAway } = useInspected();
  const [error, setError] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  async function end() {
    if (isBusy) return;
    setBusy(true);
    setError(undefined);
    const answer = await endInspectionAction(inspectionId).catch(() => null);
    setBusy(false);
    if (answer?.tone === "info") takeAway();
    else {
      setError(
        answer?.message ?? "Das hat nicht geklappt. Versuche es noch einmal.",
      );
    }
  }
  return (
    // On a low window it would take the room of the content.
    <section
      aria-label="Zugriff"
      className="border-line md:rounded-t-content @container sticky top-(--top-bar) z-5 border-b md:overflow-hidden [@media(max-height:26rem)]:static"
    >
      <BarLine
        title={`Persönlicher Bereich von ${name}`}
        detail={`Nur zum Lesen, ${until}`}
      >
        <Button aria-disabled={isBusy} onClick={() => void end()}>
          Zugriff beenden
        </Button>
      </BarLine>
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}
