import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { accountActor } from "@/lib/auth/actor";

const { query, withActingAccount } = vi.hoisted(() => ({
  query: vi.fn(),
  withActingAccount: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  query,
  withActingAccount,
  withSharedTransaction: vi.fn(),
  withTransaction: async (fn: (client: { query: typeof query }) => unknown) =>
    fn({ query }),
}));

import {
  changeInspectionSettings,
  startInspection,
  withInspection,
} from "./index";
import { inspectionMail, logInspectionEvents } from "./worker";

const id = "11111111-1111-4111-8111-111111111111";
const who = accountActor(id);

describe("the mail to the member", () => {
  const told = {
    email: "mia",
    account: "Olga",
    workspaceId: "w",
    workspace: "Firma",
    reason: "Lange krank",
    openedAt: "2026-07-01T10:00:00Z",
    endsAt: null,
    closedAt: null,
    notice: "",
    timeZone: null,
  };
  const text = (input: Partial<typeof told> | object) =>
    inspectionMail({ ...told, ...input }, new URL("https://b.example")).text;

  it("names who, why and for how long in the zone of the member", () => {
    expect(text({})).toMatch(
      /^Olga hat im Workspace „Firma“ Zugriff[\s\S]+Begründung: Lange krank[\s\S]+Beginn: 1\. Juli 2026 um 12:00\nEnde: bis auf Widerruf/,
    );
    expect(text({ endsAt: "2026-07-02T10:00:00Z" })).toContain(
      "Ende: spätestens 2. Juli 2026",
    );
    const over = text({
      closedAt: "2026-07-01T11:00:00Z",
      timeZone: "Pacific/Auckland",
    });
    expect(over).toContain("Olga hatte im Workspace");
    expect(over).toContain("Ende: 1. Juli 2026 um 23:00");
    expect(over).toContain(
      "https://b.example/workspaces/w/persoenlich/zugriffe",
    );
  });

  it("carries the notice of the workspace when there is one", () => {
    expect(text({ notice: "Fragen an den Betriebsrat" })).toContain(
      "Hinweis des Workspace: Fragen an den Betriebsrat",
    );
    expect(text({})).not.toContain("Hinweis des Workspace");
  });
});

describe("the lines for another system", () => {
  it("are written before the entries count as written", async () => {
    const order: string[] = [];
    query.mockImplementation(async (sql: string) => {
      const reads = sql.includes("inspection_events_to_log");
      order.push(reads ? "read" : "done");
      return { rows: reads ? [{ id, entry: { eventId: id } }] : [] };
    });
    const write = vi.fn(() => void order.push("line"));
    expect(await logInspectionEvents(write)).toBe(false);
    expect(order).toEqual(["read", "line", "done"]);
    expect(write).toHaveBeenCalledWith("info", expect.any(String), {
      eventId: id,
    });
  });
});

describe("input from outside", () => {
  it("does not reach the database when it is malformed", async () => {
    const start = (input: object) =>
      startInspection(who, id, {
        memberId: id,
        reason: "x",
        until: null,
        ...input,
      });
    expect(await start({ memberId: "nope" })).toEqual({
      status: "nothing_to_inspect",
    });
    expect(await start({ until: new Date("nope") })).toEqual({
      status: "invalid_end",
    });
    expect(await start({ approverId: "nope" })).toEqual({
      status: "invalid_approver",
    });
    for (const change of [
      { access: "always" },
      { toString: "off" },
      { keep_months: 24 },
      { notice: "x".repeat(2001) },
    ]) {
      expect(await changeInspectionSettings(who, id, change as object)).toEqual(
        { status: "invalid" },
      );
    }
    expect(
      await withInspection(who, "nope", { kind: "page", id }, vi.fn()),
    ).toEqual({ status: "not_open" });
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("reads nothing without an entry in the log", async () => {
    withActingAccount.mockResolvedValueOnce(null);
    const read = vi.fn();
    expect(await withInspection(who, id, { kind: "page", id }, read)).toEqual({
      status: "not_open",
    });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the way into an area", () => {
  const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => ({ file, text: readFileSync(`src/${file}`, "utf8") }));
  const having = (part: RegExp) =>
    sources.filter(({ text }) => part.test(text)).map(({ file }) => file);

  it("is one function, which writes the log first", () => {
    expect(having(/inspection_access|INSPECTION_ACCESS_SETTING/i)).toEqual([
      "lib/inspection/access.ts",
    ]);
    const access = readFileSync("src/lib/inspection/access.ts", "utf8");
    // Two of them open what the log names, the third only takes rights away.
    expect(access.match(/set_config\(/g)).toHaveLength(3);
    expect(access.match(/\[INSPECTION_ACCESS_SETTING,/g)).toHaveLength(1);
    expect(access).not.toMatch(/export const INSPECTION_ACCESS_SETTING/);
  });

  it("is taken by the operations of this folder alone, which say what they open", () => {
    expect(having(/\bwithInspection\(/).toSorted()).toEqual([
      "lib/inspection/copy.ts",
      "lib/inspection/read.ts",
    ]);
  });
});
