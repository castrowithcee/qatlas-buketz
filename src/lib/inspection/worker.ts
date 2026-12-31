import { DEFAULT_TIME_ZONE } from "@/lib/accounts/time-zone-rules";
import { readAuthEnv } from "@/lib/auth/config";
import { ownInspectionsPath } from "@/lib/auth/routes";
import { query, withTransaction } from "@/lib/db";
import { log } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";

/** What the worker does for inspections. All of it only counts without an acting account. */

/** Ends what has lapsed, tells members at the latest time and reminds of what has no end. */
export async function tendInspections(): Promise<void> {
  await query("SELECT app.tend_inspections()");
}

/** Deletes what the workspaces do not keep any longer. */
export async function purgeInspections(): Promise<void> {
  await query("SELECT app.purge_inspections()");
}

const LOG_BLOCK = 100;

/**
 * Writes the next entries of the log of all inspections to that of the worker: ids, kinds and times,
 * never a reason, name or title. After a crash in between a line comes twice, with the same eventId.
 * True when there may be more.
 */
export function logInspectionEvents(write = log): Promise<boolean> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{
      id: string;
      entry: Record<string, unknown>;
    }>("SELECT id, entry FROM app.inspection_events_to_log($1)", [LOG_BLOCK]);
    if (rows.length === 0) return false;
    for (const { entry } of rows) write("info", "personal area log", entry);
    await client.query("SELECT app.inspection_events_logged($1::uuid[])", [
      rows.map(({ id }) => id),
    ]);
    return rows.length === LOG_BLOCK;
  });
}

type Told = {
  email: string;
  account: string;
  workspaceId: string;
  workspace: string;
  reason: string;
  openedAt: Date | string;
  endsAt: Date | string | null;
  closedAt: Date | string | null;
  notice: string;
  timeZone: string | null;
};

export function inspectionMail(told: Told, publicUrl: URL): Mail {
  const time = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: told.timeZone ?? DEFAULT_TIME_ZONE,
  });
  const at = (value: Date | string) => time.format(new Date(value));
  const end = told.closedAt
    ? at(told.closedAt)
    : told.endsAt
      ? `spätestens ${at(told.endsAt)}`
      : "bis auf Widerruf";
  return {
    to: told.email,
    subject: "Qatlas One: Zugriff auf deinen persönlichen Bereich",
    text: [
      `${told.account} ${told.closedAt ? "hatte" : "hat"} im Workspace „${told.workspace}“ Zugriff auf deinen persönlichen Bereich.`,
      `Begründung: ${told.reason}`,
      `Beginn: ${at(told.openedAt)}\nEnde: ${end}`,
      "Inhalte lassen sich dabei lesen und ins Team kopieren, aber nicht ändern. Jeder Zugriff steht im Protokoll.",
      ...(told.notice ? [`Hinweis des Workspace: ${told.notice}`] : []),
      new URL(ownInspectionsPath(told.workspaceId), publicUrl).href,
    ].join("\n\n"),
  };
}

/** Nothing for a member whose account is locked or gone by now. A failure is tried again as a job. */
export async function mailInspectedMember(
  payload: unknown,
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<void> {
  const { inspectionId } = payload as { inspectionId: string };
  const { rows } = await query<Told>(
    `SELECT email, account, workspace_id AS "workspaceId", workspace, reason, opened_at AS "openedAt", ends_at AS "endsAt",
            closed_at AS "closedAt", notice, time_zone AS "timeZone" FROM app.inspection_mail($1)`,
    [inspectionId],
  );
  const told = rows[0];
  if (told) await deliver(inspectionMail(told, readAuthEnv().publicUrl));
}
