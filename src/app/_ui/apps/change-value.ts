import {
  sameTexts,
  textsOf,
  valueTexts,
  type Texts,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import type { AppEntry } from "@/lib/apps";
import type { BasePerson } from "@/lib/bases";
import { readFieldValue } from "../field-value";
import { dismissNotice, offerUndo } from "../undo";
import type { SaveAnswer } from "../use-save";
import { valueReason } from "../value-reason";
import type { AppScene } from "./data";
import { nextRound } from "./round";
import { shownEntry } from "./values";

/** Whose entry is changed: that of a view in a block, or of the page. */
export type ChangedPlace = {
  blockId: string | null;
  viewName?: string;
  /** Told of an entry that a change has taken out of there. */
  onLeft?: (entryId: string) => void;
};

/** What a change has done to an entry that is not shown there any more. */
export const leftText = ({ viewName }: ChangedPlace) =>
  `Damit gehört der Eintrag nicht mehr zu ${viewName === undefined ? "dieser Seite" : `„${viewName}“`}.`;

export const NOT_HERE = "Das kannst du hier nicht mehr ändern.";
const REFUSED = `${NOT_HERE} Deine Eingabe ist nicht gespeichert. Kopiere sie, wenn du sie noch brauchst.`;
const CONFLICT =
  "Dieser Wert wurde inzwischen geändert. Deine Eingabe ist noch da, aber nicht gespeichert. Wähle, was gelten soll.";
const MAX_TOLD = 60;

/** Whom somebody can choose: themselves, and whoever is named by an entry that is shown there. */
export const peopleFor = (
  { data, known }: AppScene,
  { blockId }: ChangedPlace,
  fieldId: string,
): BasePerson[] => {
  const own = data.edit?.account;
  const others = known
    .people(blockId, fieldId)
    .filter(({ id }) => id !== own?.id);
  return (own ? [own, ...others] : others).map((one) => ({
    ...one,
    member: true,
  }));
};

/** What the input of a field holds for the value of an entry. */
export const textsIn = (
  entry: AppEntry,
  fieldId: string,
  { fields }: Pick<AppScene, "fields">,
) => textsOf(shownEntry(entry, [fieldId], fields).entry.values[fieldId]);

/**
 * Changes one value of an entry from what it was as the person saw it, `base`, and offers to take that back. What others
 * have changed since is never overwritten, neither by this nor by taking it back. It fails without an answer.
 */
export async function changeValue(
  scene: AppScene,
  place: ChangedPlace,
  entryId: string,
  fieldId: string,
  texts: string[],
  base: string[],
): Promise<SaveAnswer<Texts>> {
  const { data, known, fields } = scene;
  const { edit } = data;
  const { blockId } = place;
  const refused = (message: string, current?: string[]) =>
    ({
      status: "refused",
      message,
      ...(current && { current: { [fieldId]: current } }),
    }) as const;
  const now = known.find(blockId, entryId)?.entry;
  if (!edit || !now?.state) return refused(REFUSED);
  const [field] = shownEntry(now, [fieldId], fields).fields;
  if (!field) return refused(REFUSED);

  const wanted = readFieldValue(field.type, texts);
  // The server trims some texts, and a number has several.
  const meant = (some: string[]) => some.map((text) => text.trim());
  const isWanted = (stored: string[]) =>
    sameTexts(meant(stored), meant(textsOf(wanted as string)));
  /** Against the entry as it is by now, unless that has the value already. */
  const against = (entry: AppEntry): SaveAnswer<Texts> => {
    const current = textsIn(entry, fieldId, scene);
    return isWanted(current)
      ? { status: "saved", value: { [fieldId]: current }, version: nextRound() }
      : refused(CONFLICT, current);
  };
  if (!sameTexts(textsIn(now, fieldId, scene), base)) return against(now);

  const answer = await edit.change(blockId, entryId, {
    state: now.state,
    values: { [fieldId]: wanted },
  });
  if (answer.status === "refused") return refused(REFUSED);
  if (answer.status === "invalid") {
    // Its input takes nothing else than these, so it is not the value.
    const isFit =
      texts.length > 0 && ["number", "checkbox"].includes(field.type);
    return refused(
      isFit
        ? REFUSED
        : field.type === "person" && texts.length > 0
          ? "Diese Person kannst du hier nicht wählen."
          : valueReason(field.type, texts),
    );
  }
  const { entry } = answer;
  const version = nextRound();
  if (entry) known.note(blockId, [entry], version);
  if (answer.status === "conflict") return against(answer.entry);

  // One message per value: an older one could not take back what was changed since.
  const key = `value:${entryId}:${fieldId}`;
  const named = `„${field.name}“ von „${now.name ?? "Ohne Namen"}“`;
  const told = (some: string[]) => {
    const text = valueTexts(
      field,
      readFieldValue(field.type, some),
      peopleFor(scene, place, fieldId),
    ).join(", ");
    if (!text) return "leer";
    return `„${text.length > MAX_TOLD ? `${text.slice(0, MAX_TOLD)}…` : text}“`;
  };
  if (!entry) {
    place.onLeft?.(entryId);
    // The server takes back nothing of an entry that is not shown there.
    offerUndo({
      key,
      text: `${named} ist gespeichert. ${leftText(place)}`,
    });
    return { status: "saved", value: { [fieldId]: texts }, version };
  }
  const stored = textsIn(entry, fieldId, scene);
  if (!isWanted(stored)) {
    // Somebody else was faster than the answer, so there is nothing of it to be taken back.
    dismissNotice(key);
    return { status: "saved", value: { [fieldId]: texts }, version };
  }

  const { state } = entry;
  const isOffered = (of: { id: string }[]) =>
    base.every((id) => of.some((one) => one.id === id));
  const canReturn =
    state !== undefined &&
    (field.type === "person"
      ? isOffered(peopleFor(scene, place, fieldId))
      : field.type !== "single_select" && field.type !== "multi_select"
        ? true
        : isOffered(fields[fieldId]?.options ?? []));
  async function undo() {
    const back = await edit!.change(blockId, entryId, {
      state: state!,
      values: { [fieldId]: readFieldValue(field!.type, base) },
    });
    if ("entry" in back) {
      const version = nextRound();
      if (back.entry) known.note(blockId, [back.entry], version);
    }
    const message = {
      changed: `${named} ist wieder ${told(base)}.`,
      conflict: `${named} wurde inzwischen erneut geändert. Es wurde nichts zurückgenommen.`,
      invalid: `${named}: Der vorige Wert lässt sich nicht mehr setzen.`,
      refused: NOT_HERE,
    }[back.status];
    // Another try would end the same.
    return { ok: back.status === "changed", message, final: true };
  }
  offerUndo({
    key,
    text: `${named} ist jetzt ${told(stored)}.`,
    ...(canReturn && { undo }),
  });
  return { status: "saved", value: { [fieldId]: stored }, version };
}
