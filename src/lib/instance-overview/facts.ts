import { PASSWORD_MAIL_JOB } from "@/lib/accounts/password-mail";
import {
  CALENDAR_MONTHS_JOB,
  CALENDAR_SYNC_JOB,
} from "@/lib/calendars/other-jobs";
import { query } from "@/lib/db";
import { WORKER_MAX_AGE_SECONDS } from "@/lib/health";
import { INSPECTION_MAIL_JOB } from "@/lib/inspection/job";
import { getInstanceSetting } from "@/lib/instance-settings";
import { FETCH_JOB } from "@/lib/link-previews/job";
import { PUSH_JOB } from "@/lib/notifications/push/job";
import { DOMAIN_MAIL_JOB } from "@/lib/shares/domain-job";
import type { Facts } from "./judge";

const MAIL_JOBS = [INSPECTION_MAIL_JOB, PASSWORD_MAIL_JOB, DOMAIN_MAIL_JOB];
/** Jobs that fail when another service is away, which has a state of its own. */
const OTHER_JOBS = [
  ...MAIL_JOBS,
  PUSH_JOB,
  FETCH_JOB,
  CALENDAR_SYNC_JOB,
  CALENDAR_MONTHS_JOB,
];
/** Four rounds of the worker. */
const REPORT_MAX_AGE_SECONDS = 60;

type Row = Omit<
  Facts,
  | "at"
  | "reader"
  | "fetcher"
  | "backupAt"
  | "linkPreviewsEnabled"
  | "backupExternal"
> & {
  reports: { service: "reader" | "fetcher"; reachable: boolean; at: string }[];
  backupAt: Date | string | null;
};

/** What the database knows about the services. It names no one and nothing they work on. */
export async function readFacts(): Promise<Facts> {
  const [{ rows }, linkPreviewsEnabled, backupExternal] = await Promise.all([
    query<Row>(
      `SELECT EXISTS (SELECT 1 FROM worker_heartbeat
                       WHERE beat_at > now() - make_interval(secs => $1)) AS "workerAlive",
              COALESCE((SELECT floor(extract(epoch FROM now() - min(run_at))) FROM job
                         WHERE status = 'queued' AND run_at <= now() AND type <> ALL ($3::text[])), 0)::float8
                AS "oldestDueJobSeconds",
              (SELECT count(*) FROM job
                WHERE status = 'queued' AND type = ANY ($4::text[]) AND created_at < now() - interval '5 minutes'
                  -- One that was put off waits on purpose.
                  AND (attempts > 0 OR run_at <= now()))::float8
                AS "waitingMails",
              f.*,
              (SELECT finished_at FROM instance_backup) AS "backupAt",
              (SELECT COALESCE(json_agg(json_build_object('service', service, 'reachable', reachable, 'at', checked_at)), '[]')
                 FROM service_check WHERE checked_at > now() - make_interval(secs => $2)) AS reports
         FROM (SELECT count(*) FILTER (WHERE type <> ALL ($3::text[]))::float8 AS "failedJobs",
                      count(*) FILTER (WHERE type = ANY ($4::text[]))::float8 AS "failedMails",
                      count(*) FILTER (WHERE type = $5)::float8 AS "failedPushes"
                 FROM job WHERE status = 'failed' AND finished_at > now() - interval '7 days') f`,
      [
        WORKER_MAX_AGE_SECONDS,
        REPORT_MAX_AGE_SECONDS,
        OTHER_JOBS,
        MAIL_JOBS,
        PUSH_JOB,
      ],
    ),
    getInstanceSetting("link_previews.enabled"),
    getInstanceSetting("backup.external"),
  ]);
  const { reports, backupAt, ...counted } = rows[0]!;
  const reportOf = (service: "reader" | "fetcher") => {
    const report = reports.find((it) => it.service === service);
    return report
      ? { reachable: report.reachable, at: new Date(report.at) }
      : null;
  };
  return {
    ...counted,
    at: new Date(),
    reader: reportOf("reader"),
    fetcher: reportOf("fetcher"),
    backupAt: backupAt ? new Date(backupAt) : null,
    linkPreviewsEnabled,
    backupExternal,
  };
}
