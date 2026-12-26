import { refresh } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import {
  chooseWorkspaceBotProtection,
  removeWorkspaceTurnstileKeys,
  saveWorkspaceTurnstileKeys,
} from "@/lib/workspaces/bot-protection";
import {
  chooseProtectionAction,
  removeKeysAction,
  saveKeysAction,
} from "./actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
}));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/workspaces/bot-protection", () => ({
  chooseWorkspaceBotProtection: vi.fn(),
  removeWorkspaceTurnstileKeys: vi.fn(),
  saveWorkspaceTurnstileKeys: vi.fn(),
}));
vi.stubEnv("PUBLIC_URL", "https://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const actor = { accountId: "a" };
const keys = { siteKey: "s", secret: "geheim", token: "t" };
const choose = () => chooseProtectionAction("w", "turnstile", 3);
const save = () => saveKeysAction("w", keys, "3");
const remove = () => removeKeysAction("w", "3");

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue(actor);
});

describe("the protection of a workspace against bots", () => {
  it("is changed for the account of the session", async () => {
    vi.mocked(chooseWorkspaceBotProtection).mockResolvedValue({
      status: "changed",
    });
    vi.mocked(saveWorkspaceTurnstileKeys).mockResolvedValue({
      ...{ status: "saved", isTest: false },
    });
    vi.mocked(removeWorkspaceTurnstileKeys).mockResolvedValue({
      status: "changed",
    });
    const answers = [await choose(), await save(), await remove()];
    expect(answers.map(({ tone }) => tone)).toEqual(["info", "info", "info"]);
    // Nothing of what was entered comes back.
    expect(JSON.stringify(answers)).not.toContain("geheim");
    const change = { protection: "turnstile", version: 3 };
    expect(vi.mocked(chooseWorkspaceBotProtection).mock.calls).toEqual([
      [actor, "w", change],
    ]);
    expect(vi.mocked(saveWorkspaceTurnstileKeys).mock.calls).toEqual([
      [actor, "w", { ...keys, version: 3 }],
    ]);
    expect(vi.mocked(removeWorkspaceTurnstileKeys).mock.calls).toEqual([
      [actor, "w", { version: 3 }],
    ]);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("shows what is stored now after a conflict", async () => {
    const conflict = { status: "version_conflict", currentVersion: 5 } as const;
    vi.mocked(chooseWorkspaceBotProtection).mockResolvedValue(conflict);
    vi.mocked(saveWorkspaceTurnstileKeys).mockResolvedValue(conflict);
    vi.mocked(removeWorkspaceTurnstileKeys).mockResolvedValue(conflict);
    for (const change of [choose, save, remove]) {
      expect(await change()).toMatchObject({ tone: "error", version: "5" });
    }
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["mismatch", /app\.test/],
    ["wrong_secret", /geheimen Schlüssel/],
    ["totp_required", /Zwei-Faktor/],
    ["forbidden", /Berechtigung/],
  ] as const)("explains %s", async (status, said) => {
    vi.mocked(saveWorkspaceTurnstileKeys).mockResolvedValue({ status });
    const answer = await save();
    expect(answer.tone).toBe("error");
    expect(answer.message).toMatch(said);
  });

  it("is for nobody without a session", async () => {
    vi.mocked(getSessionActor).mockResolvedValue(null);
    for (const change of [choose, save, remove]) {
      await expect(change()).rejects.toThrow("to /anmelden");
    }
    expect(saveWorkspaceTurnstileKeys).not.toHaveBeenCalled();
  });
});
