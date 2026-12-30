import { isScanEnabled, scannerVersion } from "@/lib/clamav";
import { queryInTime } from "@/lib/db";
import { pingService } from "@/lib/health/ping";
import { errorFields, log } from "@/lib/log";
import { checkMailServer, readSmtpConfig } from "@/lib/mail";
import { getStorage, type Storage } from "@/lib/storage";
import type { Probes } from "./judge";
import type { Reason, Service } from "./reasons";
import { watch } from "./watch";

/** What the app asks the services itself. A failure becomes a reason, and only its kind gets into the log. */

type Found<S extends keyof Probes> = Probes[S]["value"];

// Only inside the network of the stack, see src/collab/index.ts.
const LIVE_EDITING_URL = "http://collab:3001";
const SCANNER_TIMEOUT_MS = 5_000;
// Some mail servers let everybody wait for their greeting.
const MAIL_TIMEOUT_MS = 10_000;
// A mail server that sees one refused sign-in after the other locks the address of this one out.
const REFUSED_LOGIN_KEEP_MS = 5 * 60_000;

function failed(service: Service, reason: Reason, error?: unknown) {
  log("warn", "a service of the instance does not work", {
    service,
    reason,
    ...(error === undefined ? {} : errorFields(error)),
  });
  return { reason };
}

export async function checkDatabase(): Promise<Found<"database">> {
  try {
    // The first one may have to connect.
    await queryInTime("SELECT 1");
    const start = performance.now();
    await queryInTime("SELECT 1");
    return { responseMs: Math.round(performance.now() - start) };
  } catch (error) {
    return failed("database", "database_no_answer", error);
  }
}

function storageReason(error: unknown): Reason {
  const { code, $metadata } = error as {
    code?: unknown;
    $metadata?: { httpStatusCode?: number };
  };
  if (code === "ENOSPC" || code === "EDQUOT") return "storage_full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return "storage_not_writable";
  }
  const status = $metadata?.httpStatusCode ?? 0;
  return status >= 400 && status < 500
    ? "storage_refused"
    : "storage_no_answer";
}

export async function checkStorage(
  open: () => Pick<Storage, "check"> = getStorage,
): Promise<Found<"storage">> {
  let storage;
  try {
    storage = open();
  } catch (error) {
    return failed("storage", "storage_misconfigured", error);
  }
  try {
    return await storage.check();
  } catch (error) {
    return failed("storage", storageReason(error), error);
  }
}

export async function checkScanner(
  ask = () => scannerVersion(undefined, SCANNER_TIMEOUT_MS),
): Promise<Found<"virusScan">> {
  try {
    if (!isScanEnabled()) return { reason: "scan_off" };
  } catch (error) {
    return failed("virusScan", "scan_misconfigured", error);
  }
  try {
    const { signaturesFrom } = await ask();
    return { signaturesFrom };
  } catch (error) {
    return failed("virusScan", "scan_no_answer", error);
  }
}

export async function checkMail(
  timeoutMs = MAIL_TIMEOUT_MS,
): Promise<Found<"mail">> {
  if (!process.env.SMTP_HOST) return failed("mail", "mail_not_configured");
  let config;
  try {
    config = readSmtpConfig();
  } catch (error) {
    return failed("mail", "mail_misconfigured", error);
  }
  // Nobody would sign in, and most servers take nothing then.
  if (Boolean(config.user) !== Boolean(config.password)) {
    return failed("mail", "mail_misconfigured");
  }
  try {
    await checkMailServer(config, timeoutMs);
    return { reason: null };
  } catch (error) {
    const refused = (error as { code?: unknown }).code === "EAUTH";
    return failed(
      "mail",
      refused ? "mail_login_refused" : "mail_no_answer",
      error,
    );
  }
}

export const checkLiveEditing = async (
  url = LIVE_EDITING_URL,
): Promise<Found<"liveEditing">> =>
  (await pingService(url))
    ? { reason: null }
    : failed("liveEditing", "live_no_answer");

const watchAll = () => ({
  database: watch(checkDatabase, { reason: "database_no_answer" }),
  storage: watch(() => checkStorage(), { reason: "storage_no_answer" }),
  virusScan: watch(() => checkScanner(), { reason: "scan_no_answer" }),
  mail: watch(
    () => checkMail(),
    { reason: "mail_no_answer" },
    {
      keepMs: ({ reason }) =>
        reason === "mail_login_refused" ? REFUSED_LOGIN_KEEP_MS : undefined,
    },
  ),
  liveEditing: watch(() => checkLiveEditing(), { reason: "live_no_answer" }),
});

// The pages and the route handlers each have a copy of this module.
const perProcess = globalThis as {
  qatlasOneServiceWatch?: ReturnType<typeof watchAll>;
  qatlasOneLastProbes?: Probes;
};

/** All at the same time, so that it takes as long as the slowest and two seconds at most. */
export async function askServices(): Promise<Probes> {
  const ask = (perProcess.qatlasOneServiceWatch ??= watchAll());
  const [database, storage, virusScan, mail, liveEditing] = await Promise.all([
    ask.database(),
    ask.storage(),
    ask.virusScan(),
    ask.mail(),
    ask.liveEditing(),
  ]);
  const probes = { database, storage, virusScan, mail, liveEditing };
  perProcess.qatlasOneLastProbes = probes;
  return probes;
}

/** What askServices last told somebody, null when nobody has asked since the start. Asks no service. */
export const lastProbes = (): Probes | null =>
  perProcess.qatlasOneLastProbes ?? null;
