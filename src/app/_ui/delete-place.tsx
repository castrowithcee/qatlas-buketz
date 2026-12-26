"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { TeamPlaceKind } from "@/lib/permissions";
import type { PlaceContents } from "@/lib/places";
import { shownOnLines } from "./base-trash-text";
import { Button } from "./button";
import { CONTENT_ID } from "./content-id";
import { leavePlace } from "./follow-changes";
import { Field } from "./form";
import { FormSheet } from "./form-sheet";
import { EndingGuestLinks } from "./ending-guest-links";
import {
  deletePlaceAction,
  previewPlaceDeletionAction,
  restorePlaceAction,
  type DeletionPreview,
  type DeletionRefusal,
} from "./place-trash-actions";
import { offerUndo } from "./undo";

export type DeletablePlace = {
  kind: TeamPlaceKind;
  id: string;
  name: string;
  version: number;
  archived: boolean;
};

const WORDS: Record<
  TeamPlaceKind,
  { noun: string; nominative: string; deleted: string }
> = {
  project: {
    noun: "Projekt",
    nominative: "Das Projekt",
    deleted: "Gelöscht liegt es",
  },
  teamspace: {
    noun: "Teamspace",
    nominative: "Der Teamspace",
    deleted: "Gelöscht liegt er",
  },
  base: {
    noun: "Base",
    nominative: "Die Base",
    deleted: "Gelöscht liegt sie",
  },
};

const NO_ANSWER: DeletionRefusal = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.",
};

const amount = (count: number, one: string, many: string) =>
  count === 0
    ? []
    : [`${count.toLocaleString("de-DE")} ${count === 1 ? one : many}`];

function contentsText(kind: TeamPlaceKind, contents: PlaceContents): string {
  const { tasks, pages, files, boards, tables, entries } = contents;
  const held = [
    ...amount(tasks, "Aufgabe", "Aufgaben"),
    ...amount(pages, "Seite", "Seiten"),
    ...amount(files, "Datei", "Dateien"),
    ...amount(boards, "Board", "Boards"),
    ...amount(tables, "Tabelle", "Tabellen"),
    ...amount(entries, "Eintrag", "Einträge"),
  ];
  const { nominative } = WORDS[kind];
  return held.length === 0
    ? `${nominative} ist leer.`
    : `${nominative} enthält ${new Intl.ListFormat("de").format(held)}.`;
}

/**
 * Asks for the name of a place and deletes it, with a message that brings it back. Render it where
 * it stays when the row of the place goes.
 */
export function DeletePlaceSheet({
  place,
  onClose,
}: {
  place: DeletablePlace;
  onClose: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { kind, id, archived } = place;
  const [preview, setPreview] = useState<DeletionPreview | null>(null);
  // As it was when the sheet opened, so that a change of others is noticed.
  const [asked, setAsked] = useState({
    name: place.name,
    version: place.version,
  });
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isOpen = true;
    void previewPlaceDeletionAction({ kind, id })
      .catch(() => NO_ANSWER)
      .then((answer) => {
        if (!isOpen) return;
        if (answer.status === "ok") setPreview(answer);
        else setError(answer.message);
      });
    return () => {
      isOpen = false;
    };
  }, [kind, id]);

  async function send(form: FormData) {
    // The enter key sends without the button, too.
    if (!preview) return;
    setError(undefined);
    const leaves = pathname.split("/").includes(id);
    const settle = leaves ? leavePlace(id) : undefined;
    const answer = await deletePlaceAction({
      kind,
      id,
      version: asked.version,
      name: String(form.get("name")),
      leaves,
    }).catch(() => NO_ANSWER);
    if (answer.status === "refused") {
      settle?.(false);
      setError(answer.message);
      if (answer.now) setAsked(answer.now);
      return;
    }
    const { message, version, href } = answer;
    onClose();
    offerUndo({
      text: message,
      undo: () => restorePlaceAction({ kind, id, version }),
    });
    if (leaves) {
      settle!(true);
      router.replace(href);
      // The frame still lists the place.
      router.refresh();
    }
    // The menu that opened the sheet goes with the place. Once the sheet has given the focus back.
    setTimeout(() =>
      document.getElementById(CONTENT_ID)?.focus({ preventScroll: true }),
    );
  }

  const elsewhere = preview?.contents.tasksElsewhere ?? 0;
  return (
    <FormSheet
      title={`${WORDS[kind].noun} „${asked.name}“ löschen?`}
      submit={preview && "Löschen"}
      look="danger"
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <div aria-live="polite" className="flex flex-col gap-2">
        {!preview && !error && <p>Wird geladen…</p>}
        {preview && (
          <>
            <p>
              {contentsText(kind, preview.contents)}
              {elsewhere > 0 &&
                (elsewhere === 1
                  ? " 1 Aufgabe davon liegt auch in einem anderen Projekt und bleibt dort."
                  : ` ${elsewhere.toLocaleString("de-DE")} Aufgaben davon liegen auch in anderen Projekten und bleiben dort.`)}
            </p>
            {preview.shownOn &&
              shownOnLines(preview.shownOn, "Base").map((line) => (
                <p key={line} className="wrap-anywhere">
                  {line}
                </p>
              ))}
            <p>
              {preview.until
                ? `Bis ${preview.until} liegt alles im Papierkorb und lässt sich dort zurückholen.`
                : "Im Papierkorb lässt sich alles ohne Frist zurückholen."}
            </p>
            <EndingGuestLinks count={preview.guestLinks} />
            {!archived && (
              <p className="text-muted">
                Zum Aufräumen genügt oft Archivieren. Dabei bleibt alles lesbar.
              </p>
            )}
          </>
        )}
      </div>
      {preview && (
        <Field
          label={`Gib zur Bestätigung „${asked.name}“ ein`}
          name="name"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          required
        />
      )}
    </FormSheet>
  );
}

/** In the settings of a place, beside archiving it. */
export function DeleteSetting({
  place,
  ...rest
}: {
  place: { kind: TeamPlaceKind; id: string };
} & Omit<DeletablePlace, "kind" | "id">) {
  const [isAsking, setAsking] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm noscript:hidden">
      <p className="text-muted min-w-0 flex-1 basis-60">
        {WORDS[place.kind].deleted} im Papierkorb und lässt sich dort
        zurückholen.
      </p>
      <Button
        look="danger"
        aria-haspopup="dialog"
        onClick={() => setAsking(true)}
      >
        Löschen
      </Button>
      {isAsking && (
        <DeletePlaceSheet
          place={{ ...place, ...rest }}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}
