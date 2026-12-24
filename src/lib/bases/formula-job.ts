import { setTimeout } from "node:timers/promises";
import type { PoolClient } from "pg";
import { withTransaction } from "@/lib/db";
import { calculateAndKeep, queueCalculation } from "./formula-results";

/**
 * Calculates the entries of a table that wait for it, after a formula or what it reads has changed. Which
 * those are stands at the entries alone, so a job that dies, runs twice or finds other formulas than
 * it began with neither repeats nor leaves out anything. The database adds the jobs, see
 * app.queue_base_formulas. It acts for no account.
 */

/** Entries per transaction. */
const PART = 500;
/** How long one transaction calculates at most, because writers wait for the entries it has locked. */
const PART_MS = 500;
/** Then another job goes on, so that other tables get their turn. */
const RUN_MS = 60_000;
/** Between two changes that tell open pages how far it is. */
const TELL_MS = 5_000;
/** Before another round when somebody has locked all that is left. */
const PAUSE_MS = 200;

type Place = { revision: number; id: string };
const START: Place = {
  revision: -1,
  id: "00000000-0000-0000-0000-000000000000",
};
type Part = "busy" | { calculated: number; last: Place | null };

/** Calculates and keeps the next part behind a place. last is null when nothing is behind it. */
export async function calculatePart(
  client: PoolClient,
  tableId: string,
  after: Place = START,
): Promise<Part> {
  const { rows } = await client.query<{ held: Place[] | null }>(
    "SELECT app.hold_pending_base_entries($1, $2, $3, $4) AS held",
    [tableId, after.revision, after.id, PART],
  );
  const { held } = rows[0]!;
  if (!held) return "busy";
  const ids = held.map(({ id }) => id);
  const kept = await calculateAndKeep(client, ids, PART_MS);
  const done = new Set(
    kept.flatMap(({ results }) => results.map(({ id }) => id)),
  );
  const reached = held.filter(({ id }) => done.has(id));
  return { calculated: done.size, last: reached.at(-1) ?? null };
}

/** The job FORMULA_JOB. */
export async function calculateTable(
  payload: unknown,
  _lastAttempt: boolean,
  stopping: () => boolean,
): Promise<void> {
  const { tableId } = payload as { tableId: string };
  const end = Date.now() + RUN_MS;
  let toldAt = Date.now();
  let isUntold = false;
  const tell = async () => {
    if (!isUntold) return;
    await withTransaction((client) =>
      client.query("SELECT app.tell_base_calculation($1)", [tableId]),
    );
    toldAt = Date.now();
    isUntold = false;
  };
  const goOnLater = async (after: string) => {
    await tell();
    await withTransaction((client) => queueCalculation(client, tableId, after));
  };
  let isStuck = false;
  for (let after = START; ;) {
    if (stopping() || Date.now() > end) return goOnLater("0 seconds");
    const part = await withTransaction((client) =>
      calculatePart(client, tableId, after),
    );
    if (part === "busy") return goOnLater("10 seconds");
    if (part.calculated > 0) isUntold = true;
    if (Date.now() - toldAt > TELL_MS) await tell();
    if (part.last) {
      after = part.last;
      isStuck = false;
      continue;
    }
    if (isStuck) await setTimeout(PAUSE_MS);
    isStuck = true;
    const { rows } = await withTransaction((client) =>
      client.query<{ done: boolean }>(
        "SELECT app.is_base_calculated($1) AS done",
        [tableId],
      ),
    );
    if (rows[0]!.done) break;
    // Whoever had locked the rest calculates it as well, and what is still left gets another round.
    after = START;
  }
  await tell();
}
