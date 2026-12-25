import {
  REASONS,
  type Reason,
  type Service,
  type ServiceStatus,
} from "./reasons";

/** Turns what was found out about the services into what is told. No access to anything. */

/** What the app has asked the services itself. at: when. */
export type Asked<T> = { value: T; at: Date };
export type Probes = {
  database: Asked<{ responseMs: number } | { reason: Reason }>;
  storage: Asked<{ freeBytes: number | null } | { reason: Reason }>;
  virusScan: Asked<{ signaturesFrom: Date | null } | { reason: Reason }>;
  mail: Asked<{ reason: Reason | null }>;
  liveEditing: Asked<{ reason: Reason | null }>;
};

/** What stands in the database. */
export type Facts = {
  at: Date;
  workerAlive: boolean;
  /** Without jobs that belong to another service. */
  oldestDueJobSeconds: number;
  failedJobs: number;
  waitingMails: number;
  failedMails: number;
  failedPushes: number;
  /** As the worker has found them, null without a report of the last minute. */
  reader: { reachable: boolean; at: Date } | null;
  fetcher: { reachable: boolean; at: Date } | null;
  linkPreviewsEnabled: boolean;
  backupAt: Date | null;
  backupExternal: boolean;
};

export type Surroundings = {
  /** What is wrong with the key for messages to phones, null when nothing is. */
  push: Reason | null;
  filesAtProvider: boolean;
};

export type ServiceState = {
  status: ServiceStatus;
  /** Null exactly when status is ok. */
  reason: Reason | null;
  /** ISO 8601 in UTC, like every time here. Null when nobody has looked. */
  checkedAt: string | null;
};
export type Services = Record<Service, ServiceState> & {
  /** Null while it does not answer. */
  database: ServiceState & { responseMs: number | null };
  virusScan: ServiceState & { signaturesFrom: string | null };
  /** All numbers are null when they could not be read. */
  mail: ServiceState & { waiting: number | null; failed: number | null };
  jobs: ServiceState & {
    oldestDueSeconds: number | null;
    failed: number | null;
  };
  push: ServiceState & { failed: number | null };
  backup: ServiceState & {
    finishedAt: string | null;
    /** The files are in a bucket and not part of it. */
    filesAtProvider: boolean;
  };
};

const DAY_MS = 86_400_000;
const SLOW_DATABASE_MS = 500;
/** New ones come every day. clamd itself starts to warn at this age. */
const SIGNATURES_MAX_AGE_MS = 7 * DAY_MS;
const BACKUP_MAX_AGE_MS = 7 * DAY_MS;
const JOBS_MAX_WAIT_SECONDS = 15 * 60;

const state = (reason: Reason | null, at: Date | null): ServiceState => ({
  status: reason ? REASONS[reason].status : "ok",
  reason,
  checkedAt: at?.toISOString() ?? null,
});

function jobsReason(facts: Facts): Reason | null {
  if (!facts.workerAlive) return "worker_stopped";
  if (facts.failedJobs > 0) return "jobs_failed";
  return facts.oldestDueJobSeconds > JOBS_MAX_WAIT_SECONDS
    ? "jobs_waiting"
    : null;
}

function mailReason(asked: Reason | null, facts: Facts | null): Reason | null {
  if (asked || !facts) return asked;
  if (facts.failedMails > 0) return "mail_failed";
  // Without a worker they wait for that, not for the mail server.
  return facts.workerAlive && facts.waitingMails > 0 ? "mail_waiting" : null;
}

function reported(
  facts: Facts,
  report: Facts["reader"],
  whenAway: Reason,
): ServiceState {
  // What the worker found before it stopped says nothing about now.
  if (!facts.workerAlive || !report) return state("worker_silent", null);
  return state(report.reachable ? null : whenAway, report.at);
}

function backupReason(facts: Facts): Reason | null {
  if (facts.backupExternal) return "backup_external";
  if (!facts.backupAt) return "backup_never";
  return facts.at.getTime() - facts.backupAt.getTime() > BACKUP_MAX_AGE_MS
    ? "backup_old"
    : null;
}

function scanReason({ value, at }: Probes["virusScan"]): Reason | null {
  if ("reason" in value) return value.reason;
  if (!value.signaturesFrom) return "scan_no_signatures";
  return at.getTime() - value.signaturesFrom.getTime() > SIGNATURES_MAX_AGE_MS
    ? "scan_signatures_old"
    : null;
}

/** facts: null when the database did not tell them in time. */
export function judge(
  { database, storage, virusScan, mail, liveEditing }: Probes,
  facts: Facts | null,
  { push, filesAtProvider }: Surroundings,
  now = new Date(),
): Services {
  const unread = state("not_checked", now);
  return {
    database: {
      ...state(
        "reason" in database.value
          ? database.value.reason
          : database.value.responseMs > SLOW_DATABASE_MS
            ? "database_slow"
            : null,
        database.at,
      ),
      responseMs:
        "responseMs" in database.value ? database.value.responseMs : null,
    },
    storage: state(
      "reason" in storage.value ? storage.value.reason : null,
      storage.at,
    ),
    virusScan: {
      ...state(scanReason(virusScan), virusScan.at),
      signaturesFrom:
        "signaturesFrom" in virusScan.value
          ? (virusScan.value.signaturesFrom?.toISOString() ?? null)
          : null,
    },
    mail: {
      ...state(mailReason(mail.value.reason, facts), mail.at),
      waiting: facts?.waitingMails ?? null,
      failed: facts?.failedMails ?? null,
    },
    jobs: {
      ...(facts ? state(jobsReason(facts), facts.at) : unread),
      oldestDueSeconds: facts?.oldestDueJobSeconds ?? null,
      failed: facts?.failedJobs ?? null,
    },
    liveEditing: state(liveEditing.value.reason, liveEditing.at),
    push: {
      ...(push
        ? state(push, now)
        : facts
          ? state(facts.failedPushes > 0 ? "push_failed" : null, facts.at)
          : unread),
      failed: facts?.failedPushes ?? null,
    },
    fileReading: facts
      ? reported(facts, facts.reader, "reading_no_answer")
      : unread,
    linkPreviews: !facts
      ? unread
      : facts.linkPreviewsEnabled
        ? reported(facts, facts.fetcher, "previews_no_answer")
        : state("previews_off", facts.at),
    backup: {
      ...(facts ? state(backupReason(facts), facts.at) : unread),
      finishedAt: facts?.backupAt?.toISOString() ?? null,
      filesAtProvider,
    },
  };
}
