import type { Actor } from "@/lib/auth/actor";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { withActingAccount } from "@/lib/db";
import { appVersion } from "@/lib/health/version";
import { errorFields, log } from "@/lib/log";
import { pushContact, readPushKey } from "@/lib/notifications/push/key";
import { readNewRelease, type NewRelease } from "@/lib/releases";
import { readFacts } from "./facts";
import {
  judge,
  type Facts,
  type Probes,
  type Services,
  type Surroundings,
} from "./judge";
import { askServices, lastProbes } from "./probes";
import { isTrouble, type Reason } from "./reasons";

export type { Services, ServiceState } from "./judge";

/**
 * What runs, what waits and how much is stored, for an instance admin. It holds no content, no name
 * of a place and nothing that tells of a single person, and neither addresses nor secrets.
 */
export type InstanceOverview = {
  version: string;
  /** A release newer than the running version. Null without one and while the check is turned off. */
  release: NewRelease | null;
  accounts: {
    /** Without deleted ones, with the next two. */
    total: number;
    locked: number;
    /** Guests in every workspace they belong to, without locked ones. */
    guests: number;
  };
  storage: {
    /** The oldest of the numbers here, which the worker renews every hour. Null before the first time. */
    calculatedAt: string | null;
    /** The sum of all workspaces shown and of previewBytes, never what is really stored. */
    totalBytes: number;
    /** Images of link previews, in steps of 10 MB. No workspace counts them. */
    previewBytes: number;
    /** What is left on the volume, in whole GB. Null with a bucket or while the storage does not answer. */
    freeBytes: number | null;
    /**
     * All, the largest first. bytes is the sum that its owners see too, null until a new one is
     * calculated. Whether it lacks personal areas is not told, see STORAGE_NOTE.
     */
    workspaces: { id: string; name: string; bytes: number | null }[];
  };
  services: Services;
};

export type GetInstanceOverviewResult =
  | { status: "ok"; overview: InstanceOverview }
  | { status: "forbidden" | "totp_required" | "token_not_allowed" };

const GB = 1024 ** 3;
const FACTS_WAIT_MS = 2_000;

async function factsInTime(): Promise<Facts | null> {
  let timer: NodeJS.Timeout | undefined;
  const facts = readFacts().catch((error) => {
    log("error", "state of the instance not read", errorFields(error));
    return null;
  });
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), FACTS_WAIT_MS);
  });
  const result = await Promise.race([facts, late]);
  clearTimeout(timer);
  return result;
}

function pushReason(): Reason | null {
  const key = readPushKey();
  if (key === "missing") return "push_off";
  return key === "invalid" || !pushContact() ? "push_misconfigured" : null;
}

const surroundings = (): Surroundings => ({
  push: pushReason(),
  filesAtProvider: process.env.STORAGE_DRIVER === "s3",
});

type Refusal = Exclude<GetInstanceOverviewResult["status"], "ok">;

async function refusalOf(actor: Actor): Promise<Refusal | null> {
  if (actor.tokenId) return "token_not_allowed";
  const { admin, totp } = await getInstanceAdminStatus(actor.accountId);
  if (!admin) return "forbidden";
  return totp ? null : "totp_required";
}

/** Only in person, like the rest of the administration of the instance. The database checks it again. */
export async function getInstanceOverview(
  actor: Actor,
): Promise<GetInstanceOverviewResult> {
  const refusal = await refusalOf(actor);
  if (refusal) return { status: refusal };
  const [{ accounts, storage }, probes, facts, release] = await Promise.all([
    withActingAccount(actor, async (client) => {
      const { rows } = await client.query<{
        overview: Pick<InstanceOverview, "accounts" | "storage">;
      }>("SELECT app.read_instance_overview() AS overview");
      return rows[0]!.overview;
    }),
    askServices(),
    factsInTime(),
    readNewRelease(),
  ]);
  const free =
    "freeBytes" in probes.storage.value ? probes.storage.value.freeBytes : null;
  return {
    status: "ok",
    overview: {
      version: appVersion(),
      release,
      accounts,
      storage: {
        ...storage,
        freeBytes: free === null ? null : Math.round(free / GB) * GB,
      },
      services: judge(probes, facts, surroundings()),
    },
  };
}

/** Stands in while nobody has asked the services: what is not known is no trouble. */
function notAsked(at = new Date()): Probes {
  return {
    database: { value: { responseMs: 0 }, at },
    storage: { value: { freeBytes: null }, at },
    virusScan: { value: { signaturesFrom: at }, at },
    mail: { value: { reason: null }, at },
    liveEditing: { value: { reason: null }, at },
  };
}

/**
 * Whether the overview knows of a trouble: from what it last found when somebody opened it, and from
 * what stands in the database now. It asks no service itself, because every page of an instance admin
 * wants to know. Null for everybody who does not get the overview.
 */
export async function hasInstanceTrouble(
  actor: Actor,
): Promise<boolean | null> {
  if (await refusalOf(actor)) return null;
  const services = judge(
    lastProbes() ?? notAsked(),
    await factsInTime(),
    surroundings(),
  );
  return Object.values(services).some(({ status }) => isTrouble(status));
}
