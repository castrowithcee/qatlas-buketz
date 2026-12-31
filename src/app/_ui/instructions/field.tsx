"use client";

import Link from "next/link";
import { useId } from "react";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import {
  checkInstructions,
  INSTRUCTIONS_MAX_LENGTH,
} from "@/lib/instructions/text";
import { controlClass } from "../choice";
import { Notice } from "../form";
import { SaveBar } from "../save-state";
import { useSave } from "../use-save";
import { saveInstructionsAction } from "./actions";
import { InstructionsHistory } from "./history";
import type { InstructionsView } from "./view";
import { INVALID_CHARACTERS, TOO_LONG } from "./words";

/** The text as plain text, its field for who may change it, and the earlier versions. */
export function InstructionsField({
  view,
  placeholder,
}: {
  view: InstructionsView;
  placeholder: string;
}) {
  const { accountId, target, text, version, changeDenied, versions } = view;
  const id = useId();
  const save = useSave<string>({
    key: `${accountId}:instructions:${target.kind}:${target.id}`,
    value: text,
    version,
    send: (next, base) => saveInstructionsAction(target, next, base),
  });
  const { status } = checkInstructions(save.value);
  // An input that was never saved stays in reach, also when the right is gone meanwhile.
  const isEditable = changeDenied === null || save.unsent;
  const shown = (value: string) => value || "Leer";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {isEditable ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save.save();
          }}
        >
          <textarea
            aria-label="Anweisungen"
            aria-describedby={`${id}-hint`}
            aria-invalid={status !== "ok" || undefined}
            className={controlClass}
            rows={10}
            placeholder={placeholder}
            value={save.value}
            onChange={({ target }) => save.edit(target.value)}
          />
          <p className="text-muted text-[0.8125rem]">
            {save.value.length} von {INSTRUCTIONS_MAX_LENGTH} Zeichen
          </p>
          {status !== "ok" && !save.message && (
            <Notice tone="error">
              {status === "too_long" ? TOO_LONG : INVALID_CHARACTERS}
            </Notice>
          )}
          <SaveBar
            save={save}
            current={save.current !== undefined && shown(save.current)}
            own={save.current !== undefined && shown(save.value)}
          />
        </form>
      ) : text ? (
        <p className="border-line rounded-box border p-3 text-sm wrap-anywhere whitespace-pre-wrap">
          {text}
        </p>
      ) : (
        <p className="text-muted text-sm">Noch keine Anweisungen.</p>
      )}
      <p id={`${id}-hint`} className="text-muted text-[0.8125rem]">
        Qatlas One liefert diesen Text an Agents aus, erzwingt ihn aber nicht.
        Höchstens {INSTRUCTIONS_MAX_LENGTH} Zeichen.
      </p>
      {changeDenied === "totp_required" && (
        <p className="text-sm">
          Zum Ändern richte zuerst die{" "}
          <Link href={TOTP_SETUP_PATH} className="underline">
            Zwei-Faktor-Anmeldung
          </Link>{" "}
          ein.
        </p>
      )}
      {versions && <InstructionsHistory view={view} versions={versions} />}
    </div>
  );
}
