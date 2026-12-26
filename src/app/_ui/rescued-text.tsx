"use client";

import { useState } from "react";
import { Button } from "./button";
import { Notice, TextArea } from "./form";
import { dismissText, useRescuedText, type RescuedText } from "./open-pages";
import { Sheet } from "./sheet";

const WHY: Record<RescuedText["reason"], string> = {
  read_only:
    "Du darfst diese Seite nicht mehr bearbeiten. Was du zuletzt geschrieben hast, wurde nicht mehr gespeichert.",
  gone: "Du siehst diese Seite nicht mehr. Was du zuletzt geschrieben hast, wurde nicht mehr gespeichert.",
  refused:
    "Deine letzten Änderungen ließen sich nicht speichern. Die Seite zeigt wieder den gespeicherten Stand.",
  too_large:
    "Deine letzten Änderungen sind zu groß für diese Seite. Sie zeigt wieder den gespeicherten Stand.",
  removed:
    "Während du geschrieben hast, haben andere die Stelle entfernt oder verschoben. Ein Teil deines Textes fehlt deshalb auf der Seite.",
  locked:
    "Die Seite wurde gesperrt, bevor dein letzter Text gespeichert war. Er kommt auch nach dem Entsperren nicht von selbst zurück.",
  restricted:
    "Die Seite dürfen jetzt nur noch bestimmte Personen bearbeiten. Dein letzter Text war noch nicht gespeichert. Er kommt auch nicht von selbst zurück, wenn du sie wieder bearbeiten darfst.",
};

const WHY_TASK: typeof WHY = {
  ...WHY,
  read_only:
    "Du darfst diese Aufgabe nicht mehr bearbeiten. Was du zuletzt in die Beschreibung geschrieben hast, wurde nicht mehr gespeichert.",
  gone: "Du siehst diese Aufgabe nicht mehr. Was du zuletzt in die Beschreibung geschrieben hast, wurde nicht mehr gespeichert.",
  refused:
    "Deine letzten Änderungen ließen sich nicht speichern. Die Beschreibung zeigt wieder den gespeicherten Stand.",
  too_large:
    "Deine letzten Änderungen sind zu lang für diese Beschreibung. Sie zeigt wieder den gespeicherten Stand.",
  removed:
    "Während du geschrieben hast, haben andere die Stelle entfernt oder verschoben. Ein Teil deines Textes fehlt deshalb in der Beschreibung.",
};

/** Offers own text that will not be stored, once. */
export function RescuedTextSheet() {
  const rescued = useRescuedText();
  if (!rescued) return null;
  // Another text starts with nothing copied.
  return <Offer key={rescued.text} {...rescued} />;
}

function Offer({ text, reason, isTask }: RescuedText) {
  const [state, setState] = useState<"open" | "copied" | "asking" | "failed">(
    "open",
  );
  return (
    <Sheet
      title="Nicht gespeicherter Text"
      onClose={() => {
        if (state === "copied" || state === "asking") dismissText();
        // Closed by accident the text would be gone for good.
        else setState("asking");
      }}
      footer={
        <>
          {state !== "open" && (
            <Button onClick={dismissText}>
              {state === "copied" ? "Fertig" : "Text verwerfen"}
            </Button>
          )}
          <Button
            look="primary"
            onClick={() =>
              navigator.clipboard.writeText(text).then(
                () => setState("copied"),
                () => setState("failed"),
              )
            }
          >
            Text kopieren
          </Button>
        </>
      }
    >
      <p>{(isTask ? WHY_TASK : WHY)[reason]}</p>
      <TextArea label="Dein Text" readOnly value={text} rows={8} />
      {state === "copied" && <Notice>Der Text ist kopiert.</Notice>}
      {state === "asking" && (
        <Notice tone="error">
          Kopiere den Text, wenn du ihn behalten willst. Nach dem Schließen ist
          er weg.
        </Notice>
      )}
      {state === "failed" && (
        <Notice tone="error">
          Das Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn von
          Hand.
        </Notice>
      )}
    </Sheet>
  );
}
