import { beforeEach, expect, it, vi } from "vitest";
import {
  getAppEntry,
  getAppFile,
  listAppEntries,
  readAppChart,
  summarizeAppView,
  WITHOUT_ACCOUNT,
} from "@/lib/apps";
import { publicAppDataPath } from "@/lib/auth/routes";
import { GET } from "./[appId]/[...teile]/route";

vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
vi.mock("@/lib/apps", () => ({
  WITHOUT_ACCOUNT: Symbol("without an account"),
  getAppEntry: vi.fn(),
  getAppFile: vi.fn(),
  listAppEntries: vi.fn(),
  readAppChart: vi.fn(),
  summarizeAppView: vi.fn(),
}));

const APP = "0197a000-0000-7000-8000-000000000001";
const ENTRY = "0197a000-0000-7000-8000-000000000002";
const ask = (path: string) => {
  const url = new URL(`${publicAppDataPath(APP)}/${path}`, "http://app.test");
  return GET(new Request(url, { headers: { Cookie: "secret" } }), {
    params: Promise.resolve({
      appId: APP,
      teile: url.pathname.split("/").slice(3),
    }),
  });
};
const at = { appId: APP, pageId: "p", blockId: null };

beforeEach(() => {
  vi.resetAllMocks();
});

it("reads as everybody, and seals where the next part begins", async () => {
  const next = { sortedBy: ["geheim"], position: 7 };
  vi.mocked(listAppEntries).mockResolvedValue({
    ...{ status: "ok", items: [{ id: ENTRY, name: "Riesling", values: {} }] },
    next,
  });
  const first = await (await ask("pages/p/entries?limit=1")).json();
  expect(first.data).toEqual([{ id: ENTRY, name: "Riesling", values: {} }]);
  const { nextCursor } = first;
  expect(Buffer.from(nextCursor, "base64url").toString()).not.toContain(
    "geheim",
  );
  await ask(`pages/p/entries?limit=1&cursor=${nextCursor}`);
  expect(vi.mocked(listAppEntries).mock.calls).toEqual([
    [WITHOUT_ACCOUNT, at, expect.objectContaining({ after: null }), undefined],
    [WITHOUT_ACCOUNT, at, expect.objectContaining({ after: next }), undefined],
  ]);
  // It opens nothing but the same question.
  const other = await ask(`pages/p/entries?limit=1&q=x&cursor=${nextCursor}`);
  expect(other.status).toBe(404);
});

it("answers the same for all that is not there, whatever is wrong with the request", async () => {
  const none = { status: "not_found" } as const;
  vi.mocked(listAppEntries).mockResolvedValue(none);
  vi.mocked(summarizeAppView).mockResolvedValue(none);
  vi.mocked(readAppChart).mockResolvedValue(none);
  vi.mocked(getAppEntry).mockResolvedValue(null);
  vi.mocked(getAppFile).mockResolvedValue(null);
  const answers = [];
  for (const path of [
    "pages/p/entries",
    "pages/p/blocks/b/entries",
    "pages/p/blocks/b/entries/summary",
    "pages/p/blocks/b/chart",
    `pages/p/entries/${ENTRY}`,
    `pages/p/entries/${ENTRY}/files/${ENTRY}/content`,
    "pages/p/entries?filter=nein",
    "pages/p/entries?limit=0",
    "pages/p/entries?cursor=erfunden",
    "pages/p/entries?unbekannt=1",
    `pages/p/entries/${ENTRY}/files/${ENTRY}/content?purpose=x`,
    "pages/p/chart",
    `pages/p/blocks/b/entries/${ENTRY}`,
    "pages/p/blocks/b/submissions",
    "irgendwas",
  ]) {
    const answer = await ask(path);
    answers.push(
      JSON.stringify([answer.status, ...answer.headers, await answer.text()]),
    );
  }
  expect(new Set(answers).size).toBe(1);
  expect(answers[0]).toContain("404");
});

it("does not take a failure for something that is not there", async () => {
  vi.mocked(listAppEntries).mockRejectedValue(new Error("timeout exceeded"));
  await expect(ask("pages/p/entries")).rejects.toThrow("timeout");
});
