import { useContext } from "react";
import { EntryForm } from "../entry-form/entry-form";
import { PublicEntryForm } from "../entry-form/public-entry-form";
import { ArrivedLink, useAppScene } from "./data";
import { formInputsKey } from "./inputs";
import { nextRound } from "./round";
import type { BlockOf } from "./types";

/** The form of a block with what the data of the app can do for it. */
export function FormBlock({ block }: { block: BlockOf<"form"> }) {
  const { data } = useAppScene();
  const arrived = useContext(ArrivedLink);
  const { edit, forms } = data;
  const from = edit ?? forms;
  const { id, title, thanks, fields, closed } = block;
  const { send, choices } = from ?? {};
  const form = {
    ...{ title, thanks, fields, closed },
    account: edit?.account ?? null,
    // Where nothing is sent nothing is ever entered, so nothing is kept under it.
    draftKey: from ? formInputsKey(from, id) : `locked:${id}:`,
    send: send && ((values, key, proof) => send(id, values, key, proof)),
    guard: edit ? undefined : forms?.guard(id),
    choices: choices && ((fieldId, q) => choices(id, fieldId, q)),
    lockedNote: data.lockedNote,
  } satisfies Parameters<typeof EntryForm>[0];
  return forms && !edit ? (
    <PublicEntryForm
      {...form}
      own={forms.own(id)}
      arrived={arrived?.blockId === id ? arrived : null}
      onSent={nextRound}
    />
  ) : (
    <EntryForm {...form} onSent={nextRound} />
  );
}
