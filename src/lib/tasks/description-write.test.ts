import type { PoolClient } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredChange } from "@/lib/pages/collab";
import {
  joinDescription,
  prepareTaskChange,
  type PreparedDescription,
} from "./description-write";
import { storeTaskChange } from "./index";
import { DESCRIPTION_MAX_LENGTH } from "./rules";

const mergeDescription = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pages/collab", async (original) => ({
  ...(await original<object>()),
  mergeDescription,
}));

const actor = { accountId: crypto.randomUUID() };
const taskId = crypto.randomUUID();
const bytes = Uint8Array.of(1);
const change: StoredChange = { update: bytes, state: bytes, blocks: ["a"] };
const plan = {
  base: { format: 1, updates: [bytes] },
  baseText: "",
  text: "new",
  blocks: null,
};
const own: PreparedDescription = {
  base: 3,
  text: "new",
  converted: null,
  change,
  plan,
};

/** Answers each statement by the first pattern that it contains. */
function fakeClient(answers: Record<string, object[]>) {
  const query = vi.fn(async (sql: string) => {
    const found = Object.keys(answers).find((part) => sql.includes(part));
    return { rows: found ? answers[found] : [] };
  });
  return { client: { query } as unknown as PoolClient, query };
}
const atRevision = (revision: number, stateRevision: number | null = 0) =>
  fakeClient({
    "FOR UPDATE": [{ revision, stateRevision, text: "old" }],
    "FROM task t": [
      {
        id: taskId,
        current: revision,
        revision,
        isBase: true,
        text: null,
        stateRevision: revision,
        format: 1,
        state: bytes,
        updates: [],
      },
    ],
    unnest: [{ blocks: ["b"] }],
  });
const join = (client: PoolClient, description: PreparedDescription | null) =>
  joinDescription(client, {
    taskId,
    change: { description: "new", descriptionRevision: 3 },
    base: { revision: 3 },
    savesNow: false,
    description,
  });

beforeEach(() => mergeDescription.mockReset());

describe("joining a prepared description", () => {
  it("stores the change as it is while nobody else wrote", async () => {
    expect(await join(atRevision(3).client, own)).toEqual({
      status: "joined",
      write: { change, text: "new", replaced: "old", checkpoint: null },
    });
    expect(mergeDescription).not.toHaveBeenCalled();
  });

  it("adds the first checkpoint only while there is none", async () => {
    const first = { ...own, base: 0, converted: bytes };
    expect(await join(atRevision(0, null).client, first)).toMatchObject({
      write: { checkpoint: bytes },
    });
    expect(await join(atRevision(0, 0).client, first)).toMatchObject({
      write: { checkpoint: null },
    });
  });

  it("joins it with what others wrote since its base", async () => {
    const joined = { ...change, blocks: ["a", "b"] };
    mergeDescription.mockResolvedValue({
      ok: true,
      change: joined,
      text: "old new",
      merged: [],
    });
    expect(await join(atRevision(5).client, own)).toEqual({
      status: "joined",
      write: {
        change: joined,
        text: "old new",
        replaced: "old",
        checkpoint: null,
      },
    });
    expect(mergeDescription).toHaveBeenCalledWith({
      current: { format: 1, updates: [bytes] },
      plan,
      changedBlocks: ["b"],
    });
  });

  it("refuses a conflict and a text that is too long together", async () => {
    mergeDescription.mockResolvedValueOnce({
      ok: false,
      error: { code: "block_conflict", blocks: ["a"] },
    });
    expect(await join(atRevision(5).client, own)).toEqual({
      status: "block_conflict",
    });
    mergeDescription.mockResolvedValueOnce({
      ok: true,
      change,
      text: "x".repeat(DESCRIPTION_MAX_LENGTH + 1),
      merged: [],
    });
    expect(await join(atRevision(5).client, own)).toMatchObject({
      status: "invalid",
      field: "description",
    });
  });

  it("locks nothing for a text that is there already", async () => {
    const { client, query } = atRevision(5);
    expect(await join(client, { ...own, change: null })).toEqual({
      status: "joined",
      write: null,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("looks for the base again when it was not there before", async () => {
    expect(await join(atRevision(2).client, null)).toEqual({
      status: "unknown_revision",
    });
  });
});

describe("a change of a task", () => {
  const refusal = async (input: Parameters<typeof prepareTaskChange>[2]) =>
    // An id that is none, so that a change which is accepted does not reach the database.
    storeTaskChange(actor, await prepareTaskChange(actor, "none", input));

  it("needs no version for a description with its revision alone", async () => {
    const text = { description: "x", descriptionRevision: 1 };
    expect(await refusal(text)).toEqual({ status: "not_found" });
    expect(await refusal({ ...text, title: undefined })).toEqual({
      status: "not_found",
    });
    for (const input of [
      { ...text, title: "T" },
      { description: "x" },
      { title: "T" },
    ]) {
      expect(await refusal(input)).toMatchObject({ field: "version" });
    }
  });

  it("is saved at once for an agent and for who asks for it", async () => {
    const agent = { ...actor, tokenId: crypto.randomUUID() };
    const text = { description: "x", version: 1 };
    const savesNow = async (...input: Parameters<typeof prepareTaskChange>) =>
      (await prepareTaskChange(...input)).savesNow;
    expect(await savesNow(actor, "none", text)).toBe(false);
    expect(await savesNow(agent, "none", text)).toBe(true);
    expect(await savesNow(actor, "none", text, { savesNow: true })).toBe(true);
  });

  it("takes a revision only together with a description", async () => {
    expect(
      await refusal({ version: 1, title: "T", descriptionRevision: 1 }),
    ).toMatchObject({ field: "descriptionRevision" });
  });
});
