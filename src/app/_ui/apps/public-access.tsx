"use client";

import { useId, useRef, useState } from "react";
import type { PublicAppPreview, PublicAppRefusal } from "@/lib/apps";
import { Button } from "../button";
import { RadioRow } from "../choice";
import { Icon } from "../icons";
import type { useSharing } from "../share-parts";
import {
  endPublicAppAction,
  makeAppPublicAction,
  previewPublicAppAction,
  type AppAccessList,
} from "./access-actions";
import { isPublicNews, PublicNews } from "./preview-parts";

/** Why everybody cannot open the app. */
const REFUSED: Record<PublicAppRefusal, string> = {
  personal_area: "Eine App über einer persönlichen Base ist nie öffentlich.",
  archived: "Die Base ist archiviert.",
  unpublished: "Veröffentliche die App zuerst.",
  switched_off:
    "Der Owner hat öffentliche Apps für diesen Workspace abgeschaltet.",
};

/** Whether only those who were invited open the app or everybody, who sees before what that shows. */
export function PublicAccess({
  target,
  list: { opening, takesGroups },
  sharing,
}: {
  target: { baseId: string; appId: string; limit: number };
  list: Pick<AppAccessList, "opening" | "takesGroups">;
  sharing: Pick<
    ReturnType<typeof useSharing<AppAccessList>>,
    "busy" | "run" | "end" | "setAsked"
  >;
}) {
  const { isPublic, refused } = opening;
  const id = useId();
  const [asked, setAsked] = useState<PublicAppPreview>();
  const invited = useRef<HTMLDivElement>(null);
  const { busy } = sharing;

  /** The answer brings a new preview when the one that was shown does not hold any more. */
  const send = async (work: () => ReturnType<typeof makeAppPublicAction>) => {
    const answer = await work();
    setAsked(answer.preview);
    return answer;
  };
  const isResting = isPublic && refused === "switched_off";
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex min-w-0 flex-col gap-2 text-sm"
    >
      <h3 id={`${id}-title`} className="font-semibold">
        Wer hineinkommt
      </h3>
      <div role="radiogroup" aria-labelledby={`${id}-title`} aria-busy={busy}>
        <div ref={invited}>
          <RadioRow
            name={`${id}-who`}
            label="Nur Eingeladene"
            detail={`${takesGroups ? "Personen, Gruppen und Gäste" : "Personen und Gäste"} melden sich an.`}
            checked={!isPublic && !asked}
            onChange={() => {
              if (!isPublic) return setAsked(undefined);
              sharing.setAsked({
                title: "Nur noch Eingeladene?",
                text: "Ohne Konto ist die App sofort nicht mehr erreichbar, auch für alle, die sie gerade offen haben. Bestehende Zugänge bleiben.",
                confirm: "Zurückstellen",
                run: () => void sharing.end(() => endPublicAppAction(target)),
              });
            }}
          />
        </div>
        <RadioRow
          name={`${id}-who`}
          label="Öffentlich"
          detail={
            !isPublic && refused
              ? REFUSED[refused]
              : "Jeder mit dem Link, ohne Konto."
          }
          checked={isPublic || asked !== undefined}
          disabled={!isPublic && refused !== null}
          onChange={() => {
            if (!isPublic) {
              void sharing.run(() =>
                send(() => previewPublicAppAction(target)),
              );
            }
          }}
        />
      </div>
      <p role="status" className="sr-only">
        {asked ? "Die Vorschau steht unter der Auswahl." : ""}
      </p>
      {isPublic && (
        <p className="bg-raise rounded-box flex items-start gap-2 p-3">
          <Icon name="globe" className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0">
            {isResting
              ? `${REFUSED.switched_off} Bis er sie wieder erlaubt, kommen nur Eingeladene hinein.`
              : `Im Internet sichtbar. Ohne Konto kann man ${
                  opening.editLinks?.isOn
                    ? "Formulare absenden und die eigenen Angaben darin noch ändern"
                    : "nur Formulare absenden"
                }, keine anderen Einträge ändern. Wie das aussieht, zeigt in der App „Ansehen als: Ohne Konto“.`}
          </span>
        </p>
      )}
      {asked && (
        <div
          role="group"
          aria-labelledby={`${id}-ask`}
          className="bg-notice-soft rounded-box flex min-w-0 flex-col gap-3 p-4 wrap-anywhere"
        >
          <p id={`${id}-ask`} className="font-semibold">
            Für alle im Internet sichtbar machen?
          </p>
          <div id={`${id}-news`} className="flex flex-col gap-3">
            {isPublicNews(asked) ? (
              <PublicNews news={asked} />
            ) : (
              <p>Die App zeigt ohne Konto gerade nichts.</p>
            )}
            <p>
              Ohne Konto kann man nur Formulare absenden, keine anderen Einträge
              ändern. Ob Absender ihre eigenen Angaben noch ändern können,
              stellst du danach ein. Personen, Knöpfe, Teile für bestimmte
              Zugänge und Seiten mit „nur eigene Einträge“ bleiben verborgen.
              Neue Einträge sind sofort öffentlich.
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              onClick={() => {
                invited.current?.querySelector("input")?.focus();
                setAsked(undefined);
              }}
            >
              Abbrechen
            </Button>
            <Button
              look="primary"
              aria-describedby={`${id}-news`}
              aria-busy={busy}
              onClick={() =>
                void sharing.end(() =>
                  send(() =>
                    makeAppPublicAction({ ...target, token: asked.token }),
                  ),
                )
              }
            >
              Öffentlich machen
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
