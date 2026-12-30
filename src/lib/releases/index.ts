/** Whether there is a newer Qatlas One, asked once a day by the worker if the instance wants it. */
import { query } from "@/lib/db";
import { appVersion } from "@/lib/health/version";
import { getInstanceSetting } from "@/lib/instance-settings";
import { requestRelease } from "@/lib/link-previews/fetcher-client";
import { log } from "@/lib/log";
import { isNewer, parseRelease } from "./parse";

export type NewRelease = {
  version: string;
  /** What is new, as plain text. Empty when the release does not say. */
  notes: string[];
  /** ISO 8601 in UTC. */
  checkedAt: string;
};

/**
 * For the worker, as often as it likes: the database lets one call a day through, from a time of day
 * that differs between instances. A failure keeps what is known and waits for the next day.
 */
export async function checkForRelease(): Promise<void> {
  if (!(await getInstanceSetting("release_check.enabled"))) return;
  const { rows } = await query<{ claimed: boolean }>(
    "SELECT app.claim_release_check() AS claimed",
  );
  if (!rows[0]?.claimed) return;
  const answer = await requestRelease();
  const release = answer && parseRelease(answer.tag, answer.body);
  if (!release) {
    log("info", "no release read");
    return;
  }
  await query("SELECT app.store_release($1, $2)", [
    release.version,
    release.notes,
  ]);
}

/** Only for who may see the overview of the instance, which is checked by the caller. */
export async function readNewRelease(): Promise<NewRelease | null> {
  if (!(await getInstanceSetting("release_check.enabled"))) return null;
  const { rows } = await query<{
    version: string | null;
    notes: string | null;
    checkedAt: Date | string | null;
  }>(`SELECT version, notes, checked_at AS "checkedAt" FROM release_check`);
  const { version, notes, checkedAt } = rows[0] ?? {};
  if (!version || !checkedAt || !isNewer(version, appVersion())) return null;
  return {
    version,
    notes: notes ? notes.split("\n") : [],
    checkedAt: new Date(checkedAt).toISOString(),
  };
}
