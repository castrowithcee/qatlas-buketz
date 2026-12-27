import { beforeEach, describe, expect, it, vi } from "vitest";

const auditExport = vi.fn<(actor: object, of: object) => Promise<boolean>>();
vi.mock("@/lib/audit/exports", () => ({ auditExport }));
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/export", () => ({ exportWorkspace: vi.fn() }));
const { answerDownload } = await import("./answer");

const actor = { accountId: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10" };
const exported = { of: "base_archive", id: actor.accountId } as const;
/** What happened, in this order. */
let events: string[];
function download() {
  const source = (async function* () {
    events.push("read");
    yield Buffer.from("content");
  })();
  const chunks = {
    next: () => source.next(),
    return: async () => {
      events.push("freed");
      return { done: true as const, value: undefined };
    },
    allow: () => {},
    [Symbol.asyncIterator]() {
      return this;
    },
  };
  return { status: "ok" as const, fileName: "Base.zip", chunks };
}
const answer = (
  result:
    ReturnType<typeof download> | { status: "busy"; own: boolean } = download(),
  method = "GET",
) =>
  answerDownload(
    new Request("http://app.test", { method }),
    "application/zip",
    actor,
    exported,
    async () => result,
  );

beforeEach(() => {
  events = [];
  auditExport.mockReset().mockImplementation(async () => {
    events.push("audited");
    return true;
  });
});

describe("the entry in the audit log", () => {
  it("is there before anything is read for the answer", async () => {
    const response = await answer();
    expect(events).toEqual(["audited"]);
    expect(auditExport).toHaveBeenCalledExactlyOnceWith(actor, exported);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(await response.text()).toBe("content");
    expect(events).toEqual(["audited", "read"]);
  });

  it("holds up the export when it cannot be written, or the right has ended", async () => {
    auditExport.mockRejectedValueOnce(new Error("gone"));
    await expect(answer()).rejects.toThrow("gone");
    expect(events).toEqual(["freed"]);
    auditExport.mockResolvedValueOnce(false);
    await expect(answer()).rejects.toMatchObject({ init: { status: 404 } });
    expect(events).toEqual(["freed", "freed"]);
  });

  it("is left out for HEAD and for a refusal", async () => {
    const response = await answer(download(), "HEAD");
    expect(await response.text()).toBe("");
    expect(events).toEqual(["freed"]);
    await expect(answer({ status: "busy", own: true })).rejects.toThrow();
    await expect(answer({ status: "busy", own: false })).rejects.toThrow();
    expect(auditExport).not.toHaveBeenCalled();
  });
});
