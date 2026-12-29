"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import type { SaveAnswer } from "@/app/_ui/use-save";
import { getSessionActor } from "@/lib/auth/access";
import type { DiffBlock } from "@/lib/diff";
import {
  checkInstructions,
  compareInstructionsVersions,
  getInstructions,
  restoreInstructionsVersion,
  saveInstructions,
  type InstructionsTarget,
  type SaveInstructionsResult,
} from "@/lib/instructions";
import { loadVersionRows } from "./load";
import type { VersionRows } from "./view";
import { INVALID_CHARACTERS, TOO_LONG } from "./words";

type Refusal = Exclude<
  SaveInstructionsResult["status"],
  "saved" | "version_conflict"
>;

const KEPT = "Deine Eingabe ist noch da, aber nicht gespeichert.";
const REFUSALS: Record<Refusal, string> = {
  too_long: TOO_LONG,
  invalid_characters: INVALID_CHARACTERS,
  not_found: `Diesen Ort siehst du nicht mehr. ${KEPT}`,
  forbidden: `Dafür fehlt dir die Berechtigung. ${KEPT}`,
  totp_required: `Richte zuerst die Zwei-Faktor-Anmeldung ein. ${KEPT}`,
};
const CONFLICT = `Jemand hat die Anweisungen inzwischen geändert. ${KEPT}`;
const EXPIRED = "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.";

/** Arguments of an action come from the client: an unknown kind must not reach the operations. */
const known = ({ kind, id }: InstructionsTarget): InstructionsTarget => {
  if (!["workspace", "project", "agent"].includes(kind)) {
    throw new Error("unknown target");
  }
  return { kind, id: String(id) };
};

const actorOf = async () => getSessionActor(await headers());

/** base is the text that was changed: somebody else's change since then stands against the entered one. */
export async function saveInstructionsAction(
  target: InstructionsTarget,
  text: string,
  base: string,
): Promise<SaveAnswer<string>> {
  const actor = await actorOf();
  if (!actor) return { status: "refused", message: `${EXPIRED} ${KEPT}` };
  const at = known(target);
  const read = async () => {
    const found = await getInstructions(actor, at);
    return found.status === "ok" ? found.instructions : null;
  };
  const conflict = (current: string): SaveAnswer<string> => {
    refresh();
    return { status: "refused", message: CONFLICT, current };
  };
  const stored = await read();
  if (!stored) return { status: "refused", message: REFUSALS.not_found };
  const checked = checkInstructions(text);
  if (
    stored.text !== base &&
    !(checked.status === "ok" && checked.text === stored.text)
  ) {
    return conflict(stored.text);
  }
  const result = await saveInstructions(actor, at, {
    text,
    version: stored.version,
  });
  if (result.status === "saved") {
    refresh();
    const { instructions } = result;
    return {
      status: "saved",
      value: instructions.text,
      version: instructions.version,
    };
  }
  if (result.status === "version_conflict") {
    return conflict((await read())?.text ?? "");
  }
  return { status: "refused", message: REFUSALS[result.status] };
}

export async function loadVersionsAction(
  target: InstructionsTarget,
  after: string,
): Promise<VersionRows | null> {
  const actor = await actorOf();
  return actor && loadVersionRows(actor, known(target), Number(after));
}

/** What changed from one version to another, null without the right to see it. */
export async function compareVersionsAction(
  target: InstructionsTarget,
  from: number,
  to: number,
): Promise<DiffBlock[] | null> {
  const actor = await actorOf();
  if (!actor) return null;
  const found = await compareInstructionsVersions(
    actor,
    known(target),
    from,
    to,
  );
  return found.status === "ok" ? found.blocks : null;
}

/** Null: restored. version is the current one that was compared with. */
export async function restoreVersionAction(
  target: InstructionsTarget,
  number: number,
  version: number,
): Promise<string | null> {
  const actor = await actorOf();
  if (!actor) return EXPIRED;
  const result = await restoreInstructionsVersion(
    actor,
    known(target),
    number,
    version,
  );
  refresh();
  if (result.status === "saved") return null;
  if (result.status === "version_conflict") {
    return "Jemand hat die Anweisungen inzwischen geändert. Vergleiche erneut und stelle dann wieder her.";
  }
  return {
    ...REFUSALS,
    not_found: "Diese Fassung gibt es nicht mehr.",
    forbidden: "Dafür fehlt dir die Berechtigung.",
    totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  }[result.status];
}
