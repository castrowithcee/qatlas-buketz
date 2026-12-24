import type { UndoOffer } from "@/app/_ui/undo";
import { readFieldValue } from "@/app/_ui/field-value";
import type { BaseEntry } from "@/lib/bases";
import { writeEntriesAction, type EntryWrite } from "../../../entry-actions";
import { textsOf, type Texts } from "./entry-text";
import type { EntryField, TablePlace } from "./types";

/** Changes and adds many entries at once and tells what came of each value. */

export type Job = {
  /** What a message calls it. */
  label: string;
  /** As the person saw it. Undefined for a new one. */
  entry?: BaseEntry;
  /** New values, by field id. */
  values: Texts;
  /** The same as they were entered, for a message. */
  entered: Record<string, string>;
};

export type Problem = {
  label: string;
  /** Undefined for the entry as a whole. */
  field?: string;
  text?: string;
  reason: string;
};

export type Outcome = {
  /** Why nothing was written at all. */
  refused?: string;
  /** Those changed, as they are now. */
  changed: BaseEntry[];
  created: number;
  problems: Problem[];
  /** What takes the changes back. */
  back: Job[];
};

/** Of one request in characters: far below what the server takes. */
const MAX_LENGTH = 2_000_000;
const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und den Stand in der Tabelle.";

function* batches(jobs: Job[]) {
  let batch: Job[] = [];
  let length = 0;
  for (const job of jobs) {
    const size = JSON.stringify(job.values).length;
    if (batch.length > 0 && length + size > MAX_LENGTH) {
      yield batch;
      batch = [];
      length = 0;
    }
    batch.push(job);
    length += size;
  }
  if (batch.length > 0) yield batch;
}

const writeOf = ({ entry, values }: Job): EntryWrite => ({
  ...(entry && { id: entry.id, version: entry.version }),
  values,
});

export async function writeJobs(
  place: TablePlace,
  fields: EntryField[],
  jobs: Job[],
): Promise<Outcome> {
  const done: Outcome = { changed: [], created: 0, problems: [], back: [] };
  const named = (id: string) => fields.find((field) => field.id === id);
  const { workspaceId, baseId, tableId } = place;
  for (const batch of batches(jobs)) {
    const answer = await writeEntriesAction(
      { workspaceId, baseId, tableId },
      batch.map(writeOf),
    ).catch(() => ({ status: "refused", message: NO_ANSWER }) as const);
    if (answer.status === "refused") {
      if (done.changed.length + done.created === 0) {
        return { ...done, refused: answer.message };
      }
      for (const { label } of batch) {
        done.problems.push({ label, reason: answer.message });
      }
      continue;
    }
    batch.forEach((job, at) => {
      const { label, entry, values, entered } = job;
      const { version, reason, refused } = answer.results[at]!;
      for (const { fieldId, reason } of refused) {
        const [field, text] = [named(fieldId)?.name, entered[fieldId]];
        done.problems.push({ label, field, text, reason });
      }
      if (reason) done.problems.push({ label, reason });
      if (version === undefined) return;
      if (!entry) return void done.created++;
      const written = Object.keys(values).filter(
        (id) => !refused.some(({ fieldId }) => fieldId === id),
      );
      const now = {
        ...entry,
        version,
        values: {
          ...entry.values,
          ...Object.fromEntries(
            written.map((id) => [
              id,
              readFieldValue(
                named(id)!.type,
                values[id]!,
              ) as BaseEntry["values"][string],
            ]),
          ),
        },
      };
      done.changed.push(now);
      const before = Object.fromEntries(
        written.map((id) => [id, textsOf(entry.values[id] ?? undefined)]),
      );
      done.back.push({ label, entry: now, values: before, entered: {} });
    });
  }
  return done;
}

const entries = (count: number) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? "Eintrag" : "Einträge"}`;

/** What was done, in one sentence or two. */
export function outcomeText({ changed, created }: Outcome): string {
  const parts = [
    ...(changed.length > 0 ? [`${entries(changed.length)} geändert`] : []),
    ...(created > 0 ? [`${entries(created)} angelegt`] : []),
  ];
  return parts.length > 0 ? `${parts.join(", ")}.` : "Nichts wurde geändert.";
}

/** The offer to take the changes back, as far as nobody has changed these values since. */
export function undoOf(
  place: TablePlace,
  fields: EntryField[],
  outcome: Outcome,
): UndoOffer {
  return {
    text: `${outcomeText(outcome)}${outcome.created > 0 ? " Rückgängig machen lassen sich nur die Änderungen." : ""}`,
    async undo() {
      const { refused, changed, problems } = await writeJobs(
        place,
        fields,
        outcome.back,
      );
      if (refused) return { ok: false, message: refused };
      return {
        ok: true,
        message: `${entries(changed.length)} zurückgesetzt.${problems.length > 0 ? " Was inzwischen anders ist, bleibt, wie es ist." : ""}`,
      };
    },
  };
}
