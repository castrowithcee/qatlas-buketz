"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { copyText } from "@/app/_ui/copy-link";
import { Notice } from "@/app/_ui/form";

/** The one sentence a local agent needs. It holds no token. */
export function StartSentence({ origin }: { origin: string }) {
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof copyText>
  > | null>(null);
  const sentence = `Arbeite in Qatlas One unter ${origin}. Lies zuerst GET /api/v1/me/instructions und halte dich daran.`;
  return (
    <section className="flex flex-col items-start gap-2">
      <h2 className="text-base font-semibold">Anweisungen</h2>
      <p className="text-muted text-sm">
        Ein Agent liest beim Start, was im Workspace, im Projekt und bei ihm
        selbst steht. Das Genauere gilt. Lokal reicht ihm ein Satz mit der
        Adresse von Qatlas One.
      </p>
      <Button
        icon="copy"
        className="noscript:hidden"
        onClick={async () =>
          setResult(await copyText(sentence, "Startsatz kopiert."))
        }
      >
        Startsatz kopieren
      </Button>
      {result && <Notice tone={result.tone}>{result.text}</Notice>}
    </section>
  );
}
