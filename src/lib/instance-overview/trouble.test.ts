import { beforeEach, expect, it, vi } from "vitest";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { hasInstanceTrouble } from ".";
import { readFacts } from "./facts";
import type { Facts, Probes } from "./judge";
import { askServices, lastProbes } from "./probes";

vi.mock("@/lib/auth/instance-admin", () => ({
  getInstanceAdminStatus: vi.fn(),
}));
vi.mock("./facts", () => ({ readFacts: vi.fn() }));
vi.mock("./probes", () => ({ askServices: vi.fn(), lastProbes: vi.fn() }));
vi.mock("@/lib/log", () => ({ log: vi.fn(), errorFields: () => ({}) }));

const asked = <T>(value: T) => ({ value, at: new Date() });
const facts = (): Facts => ({
  at: new Date(),
  workerAlive: true,
  oldestDueJobSeconds: 0,
  failedJobs: 0,
  waitingMails: 0,
  failedMails: 0,
  failedPushes: 0,
  reader: { reachable: true, at: new Date() },
  fetcher: { reachable: true, at: new Date() },
  linkPreviewsEnabled: true,
  backupAt: new Date(),
  backupExternal: false,
});
const probes = (): Probes => ({
  database: asked({ responseMs: 3 }),
  storage: asked({ freeBytes: 10 }),
  virusScan: asked({ signaturesFrom: new Date() }),
  mail: asked({ reason: null }),
  liveEditing: asked({ reason: null }),
});
const actor = { accountId: "a" };

beforeEach(() => {
  vi.clearAllMocks();
  // Off is no trouble.
  vi.stubEnv("VAPID_PRIVATE_KEY", "");
  vi.mocked(getInstanceAdminStatus).mockResolvedValue({
    admin: true,
    totp: true,
  });
  vi.mocked(readFacts).mockResolvedValue(facts());
  vi.mocked(lastProbes).mockReturnValue(probes());
});

it("knows what the overview last found, without asking a service", async () => {
  expect(await hasInstanceTrouble(actor)).toBe(false);
  vi.mocked(lastProbes).mockReturnValue({
    ...probes(),
    mail: asked({ reason: "mail_no_answer" }),
  });
  expect(await hasInstanceTrouble(actor)).toBe(true);
  expect(askServices).not.toHaveBeenCalled();
});

it("knows what stands in the database, also before the overview was opened", async () => {
  vi.mocked(lastProbes).mockReturnValue(null);
  expect(await hasInstanceTrouble(actor)).toBe(false);
  vi.mocked(readFacts).mockResolvedValue({ ...facts(), workerAlive: false });
  expect(await hasInstanceTrouble(actor)).toBe(true);
});

it("takes what could not be read for no trouble", async () => {
  vi.mocked(readFacts).mockRejectedValue(new Error("away"));
  expect(await hasInstanceTrouble(actor)).toBe(false);
});

it("tells nobody else, and reads nothing for them", async () => {
  for (const status of [
    { admin: false, totp: true },
    { admin: false, totp: false },
    { admin: true, totp: false },
  ]) {
    vi.mocked(getInstanceAdminStatus).mockResolvedValue(status);
    expect(await hasInstanceTrouble(actor)).toBeNull();
  }
  vi.mocked(getInstanceAdminStatus).mockResolvedValue({
    admin: true,
    totp: true,
  });
  expect(await hasInstanceTrouble({ ...actor, tokenId: "t" })).toBeNull();
  expect(readFacts).not.toHaveBeenCalled();
});
