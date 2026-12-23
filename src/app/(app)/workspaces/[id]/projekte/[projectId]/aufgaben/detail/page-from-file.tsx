"use client";

import Link from "next/link";
import { useState } from "react";
import { Notice } from "@/app/_ui/form";
import { Menu } from "@/app/_ui/menu";
import type { NoteCode } from "@/lib/pages/format/read-context";
import {
  createPageFromFileAction,
  type FilePageAnswer,
} from "../attachment-actions";
import { NO_ANSWER } from "./use-send";

const NOTES: Record<NoteCode, string> = {
  html_as_text: "HTML steht als Text da",
  footnote_as_text: "Eine Fußnote steht als Text da",
  unknown_directive: "Eine unbekannte Direktive steht als Text da",
  invalid_directive: "Eine unvollständige Direktive steht als Text da",
  attribute_ignored: "Eine Angabe einer Direktive fehlt",
  code_info_ignored: "Zusätze zur Sprache eines Codeblocks fehlen",
  image_as_link: "Ein fremdes Bild wurde zum Link",
  address_removed: "Eine unzulässige Adresse wurde entfernt",
  definition_ignored: "Eine ungenutzte Linkdefinition fehlt",
  number_ignored: "Eine Aufgabe in einer nummerierten Liste verlor ihre Nummer",
  characters_removed: "Steuerzeichen wurden entfernt",
};

/** The menu of a Markdown attachment, and what came of taking it over as a page. */
export function PageFromFile({ file, name }: { file: string; name: string }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<FilePageAnswer | null>(null);

  async function create() {
    setBusy(true);
    setAnswer(null);
    setAnswer(
      await createPageFromFileAction(file).catch(() => ({
        status: "refused" as const,
        message: NO_ANSWER,
      })),
    );
    setBusy(false);
  }

  return (
    <>
      <Menu
        label={`Aktionen: „${name}“`}
        look="quiet"
        items={[{ id: "page", label: "Als Seite übernehmen", disabled: busy }]}
        onSelect={() => void create()}
      />
      {busy && <Notice>Seite wird angelegt.</Notice>}
      {answer?.status === "refused" && (
        <Notice tone="error">{answer.message}</Notice>
      )}
      {answer?.status === "done" && (
        <div role="status" className="flex w-full flex-col gap-1">
          <p className="break-words">
            {`Seite „${answer.title}“ angelegt. `}
            <Link
              href={answer.href}
              className="text-accent min-h-target inline-flex items-center underline"
            >
              Seite öffnen
            </Link>
          </p>
          {answer.notes.length > 0 && (
            <ul aria-label="Hinweise zur Umwandlung" className="text-muted">
              {answer.notes.map(({ code, line }, at) => (
                <li key={at}>{`Zeile ${line}: ${NOTES[code]}.`}</li>
              ))}
              {answer.omittedNotes > 0 && (
                <li>{`Weitere Hinweise: ${answer.omittedNotes}.`}</li>
              )}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
