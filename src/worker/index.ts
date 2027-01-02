import { randomUUID } from "node:crypto";
import { AUDIT_COUNT_JOB } from "@/lib/audit/count";
import { carryOutNextRun, raiseDueAutomations } from "@/lib/automations";
import { BASE_CONVERSION_JOB } from "@/lib/bases/conversion-job";
import { FORMULA_JOB } from "@/lib/bases/formula-results";
import { BASE_UNDO_JOB } from "@/lib/bases/history-undo-job";
import {
  endInvalidPublicBases,
  makeNextPublicBase,
} from "@/lib/bases/public-job";
import { BASE_PURGE_JOB } from "@/lib/bases/purge";
import {
  CALENDAR_MONTHS_JOB,
  CALENDAR_SYNC_JOB,
} from "@/lib/calendars/other-jobs";
import { queueDueCalendars } from "@/lib/calendars/other-sync";
import { CHAT_RETENTION_JOB } from "@/lib/chat";
import { closePool } from "@/lib/db";
import { DOMAIN_MAIL_JOB, tendPublicDomains } from "@/lib/shares/domain-job";
import { queueUnreadFiles, READ_JOB, runScanRound } from "@/lib/files";
import { BASE_IMPORT_JOB } from "@/lib/import/bases/job";
import { PERSONAL_EXPORT_JOB } from "@/lib/export/personal-export";
import { PASSWORD_MAIL_JOB } from "@/lib/accounts/password-mail";
import { INSPECTION_MAIL_JOB } from "@/lib/inspection/job";
import { logInspectionEvents, tendInspections } from "@/lib/inspection/worker";
import { recordVersion } from "@/lib/health/version-log";
import { reportServices } from "@/lib/instance-overview/report";
import { PAGE_IMPORT_JOB } from "@/lib/import/pages/job";
import { FETCH_JOB } from "@/lib/link-previews/job";
import { CHAT_NOTIFY_JOB } from "@/lib/notifications/chat";
import { tellDeadlines } from "@/lib/notifications/deadlines";
import { tellPageReviews } from "@/lib/notifications/page-reviews";
import { announcePushKey } from "@/lib/notifications/push/deliver";
import { PUSH_JOB } from "@/lib/notifications/push/job";
import { tellTokenExpiry } from "@/lib/notifications/token-expiry";
import {
  claimNext,
  complete,
  DELIVERY_JOB,
  enqueueUnlessPending,
  fail,
  recordHeartbeat,
  removeHeartbeat,
  type Job,
  type JobTypes,
} from "@/lib/jobs";
import { errorFields, log } from "@/lib/log";
import { tendDepartures } from "@/lib/personal/worker";
import { PLACE_PURGE_JOB } from "@/lib/places/purge";
import { checkForRelease } from "@/lib/releases";
import {
  indexMessages,
  indexWaitingEntries,
  rebuildSearchStep,
  removeUnusedWords,
} from "@/lib/search/rebuild";
import { queueSymbolScans } from "@/lib/symbols/scan";
import { TEMPLATE_USE_JOB } from "@/lib/templates/use-order";
import { WORKSPACE_BEGIN_JOB } from "@/lib/workspaces/begin";
import { WORKSPACE_PURGE_JOB } from "@/lib/workspaces/purge";
import {
  refreshInstanceStorage,
  refreshWorkspaceUsage,
} from "@/lib/workspaces/usage-refresh";
import { handlers } from "./handlers";
import { writeFileSync } from "node:fs";

const HEARTBEAT_INTERVAL_MS = 10_000;
const POLL_INTERVAL_MS = 1_000;
const CLEANUP_INTERVAL_MS = 3_600_000;
/** Webhooks that are served at the same time, so that a slow receiver holds up few others. */
const MAX_DELIVERIES = 4;
/** Messages to phones at the same time. Each holds its place for ten seconds at most. */
const MAX_PUSHES = 8;
/** Together no more than the fetcher serves at the same time. */
const MAX_FETCHES = 2;
const MAX_CALENDARS = 2;
const SCAN_ROUND_INTERVAL_MS = 60_000;
const UNREAD_ROUND_INTERVAL_MS = 30_000;
const DATE_ROUND_INTERVAL_MS = 60_000;
const REPORT_INTERVAL_MS = 15_000;
// Read by the container healthcheck (compose.yaml): touched after each successful heartbeat.
const ALIVE_FILE = "/tmp/worker-alive";

const workerId = randomUUID();
let stopping = false;
const sleeping = new Set<() => void>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      sleeping.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    sleeping.add(wake);
  });
}

async function beat(): Promise<void> {
  try {
    await recordHeartbeat(workerId);
    writeFileSync(ALIVE_FILE, String(Date.now()));
  } catch (error) {
    log("error", "worker heartbeat failed", errorFields(error));
  }
}

async function scheduleCleanup(): Promise<void> {
  try {
    for (const type of [
      "jobs.cleanup",
      "idempotency.cleanup",
      "rate_limits.cleanup",
      "public_forms.cleanup",
      "assistants.cleanup",
      "changes.cleanup",
      "tasks.purge",
      "fields.purge",
      "files.cleanup",
      "imports.cleanup",
      "webhooks.cleanup",
      "automations.cleanup",
      "page_history.cleanup",
      "task_descriptions.cleanup",
      "pages.purge",
      "files.purge",
      "board_history.cleanup",
      "base_history.cleanup",
      "boards.purge",
      "board_guests.cleanup",
      "chat_channels.purge",
      "chat_inbox.cleanup",
      CHAT_RETENTION_JOB,
      PLACE_PURGE_JOB,
      BASE_PURGE_JOB,
      WORKSPACE_PURGE_JOB,
      "notifications.cleanup",
      "link-previews.cleanup",
      "inspections.cleanup",
      "audit_log.cleanup",
    ]) {
      await enqueueUnlessPending(type);
    }
  } catch (error) {
    log("error", "worker scheduling failed", errorFields(error));
  }
}

async function processJob(job: Job): Promise<void> {
  try {
    const handler = handlers[job.type];
    if (!handler) throw new Error("no handler registered");
    await handler(job.payload, job.attempts >= job.maxAttempts, () => stopping);
    await complete(job.id);
  } catch (error) {
    const outcome = await fail(job);
    // Only id and type, never the payload.
    log("error", "job failed", {
      jobId: job.id,
      jobType: job.type,
      attempt: job.attempts,
      outcome,
      ...errorFields(error),
    });
  }
}

/**
 * Claims and starts jobs until the worker stops, at most limit at the same time. idle does other work
 * while no job is due and tells whether there was any.
 */
async function runJobs(
  types: JobTypes,
  limit: number,
  idle?: () => Promise<boolean>,
): Promise<void> {
  const running = new Set<Promise<void>>();
  while (!stopping) {
    if (running.size >= limit) {
      await Promise.race(running);
      continue;
    }
    try {
      const job = await claimNext(workerId, types);
      if (job) {
        const work = processJob(job)
          .catch((error) =>
            log("error", "worker queue error", errorFields(error)),
          )
          .finally(() => running.delete(work));
        running.add(work);
        continue;
      }
      if (await idle?.()) continue;
    } catch (error) {
      log("error", "worker queue error", errorFields(error));
    }
    await sleep(POLL_INTERVAL_MS);
  }
  await Promise.all(running);
}

/**
 * Indexes entries of bases that wait and rebuilds the search index, both in steps, and then clears its words. Not a job: it can take
 * an hour, and where it is stands in the database.
 */
async function maintainSearchIndex(): Promise<void> {
  while (!stopping) {
    for (const [name, step] of [
      [
        "search rebuild",
        // What somebody has just written goes before a rebuild, which can take an hour.
        async () =>
          (await indexWaitingEntries()) ||
          (await indexMessages()) ||
          (await rebuildSearchStep()),
      ],
      ["removal of unused search words", removeUnusedWords],
    ] as const) {
      try {
        while (!stopping && (await step())) continue;
      } catch (error) {
        log("error", `${name} failed`, errorFields(error));
      }
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

/** Works through a queue of its own, so that thousands of entries delay no job. next: whether there was one. */
async function carryOut(
  name: string,
  next: () => Promise<boolean>,
): Promise<void> {
  while (!stopping) {
    try {
      while (!stopping && (await next())) continue;
    } catch (error) {
      log("error", `${name} failed`, errorFields(error));
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

/** Not a job either, and apart from the queue, so that no long job delays a date that has come. */
async function watchDates(
  name: string,
  look: () => Promise<void>,
  intervalMs = DATE_ROUND_INTERVAL_MS,
): Promise<void> {
  while (!stopping) {
    try {
      await look();
    } catch (error) {
      log("error", `${name} failed`, errorFields(error));
    }
    await sleep(intervalMs);
  }
}

async function main(): Promise<void> {
  log("info", "worker started", { service: "worker" });
  // Fail fast (and let the restart policy retry) if the database is unreachable at startup.
  await recordHeartbeat(workerId);
  writeFileSync(ALIVE_FILE, String(Date.now()));
  await announcePushKey();
  await recordVersion();
  const heartbeat = setInterval(() => void beat(), HEARTBEAT_INTERVAL_MS);

  await scheduleCleanup();
  const cleanup = setInterval(
    () => void scheduleCleanup(),
    CLEANUP_INTERVAL_MS,
  );

  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log("info", "worker stopping", { signal });
    for (const wake of [...sleeping]) wake();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  let nextScanRound = 0;
  // Not a job: one a minute would fill the queue table. Runs only while no job is due.
  const scan = async () => {
    if (Date.now() < nextScanRound) return false;
    nextScanRound = Date.now() + SCAN_ROUND_INTERVAL_MS;
    await runScanRound();
    await queueSymbolScans();
    return true;
  };
  let nextUnreadRound = 0;
  // Catches up on file versions without text, one block after the other.
  const unread = async () => {
    if (Date.now() < nextUnreadRound) return false;
    nextUnreadRound = Date.now() + UNREAD_ROUND_INTERVAL_MS;
    if ((await queueUnreadFiles()) === 0) return false;
    nextUnreadRound = 0;
    return true;
  };
  // Other people's servers, a file that takes its whole time limit, a large import, a large chat, place,
  // table or workspace to delete, a table that is calculated again or converted, a long history that is taken back, a
  // large export, a large project made of a template, a slow mail server and counting a large workspace hold up nothing else.
  await Promise.all([
    runJobs(
      {
        except: [
          DELIVERY_JOB,
          CHAT_NOTIFY_JOB,
          PUSH_JOB,
          READ_JOB,
          FETCH_JOB,
          CALENDAR_SYNC_JOB,
          CALENDAR_MONTHS_JOB,
          PAGE_IMPORT_JOB,
          BASE_IMPORT_JOB,
          CHAT_RETENTION_JOB,
          PLACE_PURGE_JOB,
          BASE_PURGE_JOB,
          WORKSPACE_PURGE_JOB,
          PERSONAL_EXPORT_JOB,
          TEMPLATE_USE_JOB,
          WORKSPACE_BEGIN_JOB,
          FORMULA_JOB,
          BASE_CONVERSION_JOB,
          BASE_UNDO_JOB,
          INSPECTION_MAIL_JOB,
          DOMAIN_MAIL_JOB,
          PASSWORD_MAIL_JOB,
          AUDIT_COUNT_JOB,
        ],
      },
      1,
      scan,
    ),
    runJobs({ only: DELIVERY_JOB }, MAX_DELIVERIES),
    // One conversation after the other, and none behind a long job: somebody waits for an answer.
    runJobs({ only: CHAT_NOTIFY_JOB }, 1),
    runJobs({ only: PUSH_JOB }, MAX_PUSHES),
    runJobs({ only: READ_JOB }, 1, unread),
    runJobs({ only: FETCH_JOB }, MAX_FETCHES),
    runJobs({ only: CALENDAR_SYNC_JOB }, MAX_CALENDARS),
    // Somebody looks at an empty month meanwhile.
    runJobs({ only: CALENDAR_MONTHS_JOB }, 1),
    watchDates("calendars of others", queueDueCalendars),
    maintainSearchIndex(),
    watchDates("deadline reminders", tellDeadlines),
    watchDates("reminders of tokens that end", tellTokenExpiry),
    watchDates("reminders of pages to check again", tellPageReviews),
    watchDates("dates of rules", raiseDueAutomations),
    carryOut("carrying out rules", carryOutNextRun),
    carryOut("bases on public pages", makeNextPublicBase),
    watchDates("end of bases on public pages", endInvalidPublicBases),
    watchDates("care for inspections", tendInspections),
    watchDates("notices of areas to be deleted", tendDepartures),
    carryOut("log of inspections", logInspectionEvents),
    watchDates("domains of public teamspaces", () =>
      tendPublicDomains(() => stopping),
    ),
    watchDates("usage of workspaces", () =>
      refreshWorkspaceUsage(() => stopping),
    ),
    watchDates("storage of the instance", refreshInstanceStorage),
    watchDates("check for a new version", checkForRelease),
    watchDates("state of services", reportServices, REPORT_INTERVAL_MS),
    runJobs({ only: PAGE_IMPORT_JOB }, 1),
    runJobs({ only: BASE_IMPORT_JOB }, 1),
    runJobs({ only: CHAT_RETENTION_JOB }, 1),
    runJobs({ only: PLACE_PURGE_JOB }, 1),
    runJobs({ only: BASE_PURGE_JOB }, 1),
    runJobs({ only: WORKSPACE_PURGE_JOB }, 1),
    runJobs({ only: PERSONAL_EXPORT_JOB }, 1),
    runJobs({ only: TEMPLATE_USE_JOB }, 1),
    // Apart from those: a new owner waits for the first contents.
    runJobs({ only: WORKSPACE_BEGIN_JOB }, 1),
    runJobs({ only: FORMULA_JOB }, 1),
    runJobs({ only: BASE_CONVERSION_JOB }, 1),
    runJobs({ only: BASE_UNDO_JOB }, 1),
    runJobs({ only: INSPECTION_MAIL_JOB }, 1),
    runJobs({ only: DOMAIN_MAIL_JOB }, 1),
    runJobs({ only: PASSWORD_MAIL_JOB }, 1),
    // Owners hear within a minute that much was deleted, whatever else there is to do.
    runJobs({ only: AUDIT_COUNT_JOB }, 1),
  ]);

  clearInterval(heartbeat);
  clearInterval(cleanup);
  try {
    // Removed so that health turns red immediately instead of after the max age.
    await removeHeartbeat(workerId);
  } catch (error) {
    log("error", "worker heartbeat cleanup failed", errorFields(error));
  }
  await closePool();
  log("info", "worker stopped", { service: "worker" });
}

main().catch((error) => {
  log("error", "worker crashed", errorFields(error));
  process.exit(1);
});
