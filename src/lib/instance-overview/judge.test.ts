import { describe, expect, it } from "vitest";
import { judge, type Facts, type Probes } from "./judge";
import { REASONS, SERVICE_LABELS, type Reason, type Service } from "./reasons";

const now = new Date("2027-03-10T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const DAY = 24 * 60;

const asked = <T>(value: T) => ({ value, at: now });
const probes: Probes = {
  database: asked({ responseMs: 3 }),
  storage: asked({ freeBytes: 10 }),
  virusScan: asked({ signaturesFrom: ago(DAY) }),
  mail: asked({ reason: null }),
  liveEditing: asked({ reason: null }),
};
const facts: Facts = {
  at: now,
  workerAlive: true,
  oldestDueJobSeconds: 0,
  failedJobs: 0,
  waitingMails: 0,
  failedMails: 0,
  failedPushes: 0,
  reader: { reachable: true, at: ago(0.2) },
  fetcher: { reachable: true, at: ago(0.2) },
  linkPreviewsEnabled: true,
  backupAt: ago(DAY),
  backupExternal: false,
};
const around = { push: null, filesAtProvider: false };

/** The services that are not ok, with their reasons. */
function troubles(services: ReturnType<typeof judge>) {
  return Object.fromEntries(
    Object.entries(services).flatMap(([service, { reason }]) =>
      reason ? [[service, reason]] : [],
    ),
  );
}

describe("the state of the instance", () => {
  it("is ok for every service when nothing is wrong", () => {
    const services = judge(probes, facts, around, now);
    expect(Object.keys(services).sort()).toEqual(
      Object.keys(SERVICE_LABELS).sort(),
    );
    for (const [name, service] of Object.entries(services)) {
      expect(service, name).toMatchObject({
        status: "ok",
        reason: null,
        checkedAt: expect.stringMatching(/^2027-03-10T1/),
      });
    }
    expect(services.database.responseMs).toBe(3);
    expect(services.backup.finishedAt).toBe(ago(DAY).toISOString());
  });

  it.each<[string, Partial<Probes>, Partial<Facts>, object]>([
    [
      "a database that is slow",
      { database: asked({ responseMs: 501 }) },
      {},
      { database: "database_slow" },
    ],
    [
      "a storage that fails",
      { storage: asked({ reason: "storage_full" }) },
      {},
      { storage: "storage_full" },
    ],
    [
      "a scan that is turned off",
      { virusScan: asked({ reason: "scan_off" }) },
      {},
      { virusScan: "scan_off" },
    ],
    [
      "a scanner without signatures",
      { virusScan: asked({ signaturesFrom: null }) },
      {},
      { virusScan: "scan_no_signatures" },
    ],
    [
      "signatures of more than a week",
      { virusScan: asked({ signaturesFrom: ago(7 * DAY + 1) }) },
      {},
      { virusScan: "scan_signatures_old" },
    ],
    [
      "a mail server that refuses, also with failed mails",
      { mail: asked({ reason: "mail_login_refused" }) },
      { failedMails: 2, waitingMails: 1 },
      { mail: "mail_login_refused" },
    ],
    ["failed mails", {}, { failedMails: 2 }, { mail: "mail_failed" }],
    ["waiting mails", {}, { waitingMails: 1 }, { mail: "mail_waiting" }],
    ["failed jobs", {}, { failedJobs: 1 }, { jobs: "jobs_failed" }],
    [
      "jobs that wait",
      {},
      { oldestDueJobSeconds: 901 },
      { jobs: "jobs_waiting" },
    ],
    [
      "live editing that is away",
      { liveEditing: asked({ reason: "live_no_answer" }) },
      {},
      { liveEditing: "live_no_answer" },
    ],
    ["failed messages", {}, { failedPushes: 1 }, { push: "push_failed" }],
    [
      "a reader that is away",
      {},
      { reader: { reachable: false, at: now } },
      { fileReading: "reading_no_answer" },
    ],
    [
      "a fetcher that is away",
      {},
      { fetcher: { reachable: false, at: now } },
      { linkPreviews: "previews_no_answer" },
    ],
    [
      "previews that are turned off, whatever the fetcher does",
      {},
      { linkPreviewsEnabled: false, fetcher: { reachable: false, at: now } },
      { linkPreviews: "previews_off" },
    ],
    ["no backup", {}, { backupAt: null }, { backup: "backup_never" }],
    [
      "a backup of more than a week",
      {},
      { backupAt: ago(7 * DAY + 1) },
      { backup: "backup_old" },
    ],
    [
      "a backup of somebody else",
      {},
      { backupAt: null, backupExternal: true },
      { backup: "backup_external" },
    ],
    [
      // Everything that waits then waits for the worker, and what it said before does not count.
      "a worker that stands still",
      {},
      {
        workerAlive: false,
        oldestDueJobSeconds: 5000,
        waitingMails: 3,
        fetcher: { reachable: false, at: now },
      },
      {
        jobs: "worker_stopped",
        fileReading: "worker_silent",
        linkPreviews: "worker_silent",
      },
    ],
    [
      "a worker that has not reported yet",
      {},
      { reader: null },
      { fileReading: "worker_silent" },
    ],
  ])("tells of %s and of nothing else", (_, probe, fact, expected) => {
    expect(
      troubles(
        judge({ ...probes, ...probe }, { ...facts, ...fact }, around, now),
      ),
    ).toEqual(expected);
  });

  it("does not know what the database did not tell", () => {
    const services = judge(
      { ...probes, database: asked({ reason: "database_no_answer" }) },
      null,
      around,
      now,
    );
    expect(troubles(services)).toEqual({
      database: "database_no_answer",
      jobs: "not_checked",
      push: "not_checked",
      fileReading: "not_checked",
      linkPreviews: "not_checked",
      backup: "not_checked",
    });
    expect(services.jobs).toMatchObject({
      status: "unknown",
      failed: null,
      oldestDueSeconds: null,
    });
    expect(services.database.responseMs).toBeNull();
  });

  it("calls phones off without a key and hints at files elsewhere", () => {
    const services = judge(
      probes,
      { ...facts, failedPushes: 2 },
      { push: "push_off", filesAtProvider: true },
      now,
    );
    expect(services.push.status).toBe("off");
    expect(services.backup).toMatchObject({
      status: "ok",
      filesAtProvider: true,
    });
  });
});

describe("the reasons", () => {
  it("name a next step for every trouble, and what is off or done elsewhere is none", () => {
    for (const [key, reason] of Object.entries(REASONS)) {
      const isTrouble = !["off", "external"].includes(reason.status);
      expect("next" in reason, key).toBe(isTrouble);
      const text = reason.message + ("next" in reason ? reason.next : "");
      expect(text, key).not.toMatch(/[–—;]|\s-\s/);
    }
  });

  it("keep apart what is off, disturbed and unknown", () => {
    const status = (reason: Reason) => REASONS[reason].status;
    expect(status("scan_off")).toBe("off");
    expect(status("backup_external")).toBe("external");
    expect(status("worker_silent")).toBe("unknown");
    expect(status("worker_stopped")).toBe("error");
  });

  it("have a label for every service without the name of a container", () => {
    for (const service of Object.keys(SERVICE_LABELS) as Service[]) {
      expect(service).not.toMatch(/^(db|clamav|collab|reader|fetcher)$/);
    }
  });
});
