import { query } from "@/lib/db";
import { errorFields, log } from "@/lib/log";

/**
 * How often files are opened, for whoever tidies up. A file counts as opened when its content is
 * delivered from the start, to anybody and by any way that leads to it, or when its page shows it as
 * text or cannot show it. Small pictures in lists, exports, copies and what the app or the worker read
 * themselves do not count, and neither does the inspection of a personal area, which has its own record.
 *
 * Nobody is noted, only the file and the day. Collected in memory and written later, so that no
 * download waits for it or fails with it: a process that ends loses what it has not written.
 */

const WRITE_AFTER_MS = 60_000;
/** Beyond that many files a process counts no further ones until it has written. */
const MAX_FILES = 10_000;

type Opened = { day: string; fileId: string; firstAt: Date; opens: number };
let collected = new Map<string, Opened>();

export function noteFileOpened(fileId: string, at = new Date()): void {
  const day = at.toISOString().slice(0, 10);
  const key = `${day} ${fileId.toLowerCase()}`;
  const known = collected.get(key);
  if (known) {
    known.opens++;
    return;
  }
  if (collected.size >= MAX_FILES) return;
  if (collected.size === 0) {
    setTimeout(() => void writeFileOpens(), WRITE_AFTER_MS).unref();
  }
  collected.set(key, { day, fileId, firstAt: at, opens: 1 });
}

/** Never throws: what cannot be written is dropped. */
export async function writeFileOpens(): Promise<void> {
  const all = [...collected.values()];
  collected = new Map();
  for (const day of new Set(all.map((it) => it.day))) {
    const ofDay = all.filter((it) => it.day === day);
    try {
      await query("SELECT app.count_file_opens($1, $2, $3, $4)", [
        day,
        ofDay.map(({ fileId }) => fileId),
        ofDay.map(({ firstAt }) => firstAt.toISOString()),
        ofDay.map(({ opens }) => opens),
      ]);
    } catch (error) {
      log("warn", "counting opened files failed", errorFields(error));
    }
  }
}
