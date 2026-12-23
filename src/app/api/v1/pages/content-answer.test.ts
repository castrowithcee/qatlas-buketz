import { describe, expect, it } from "vitest";
import { ConversionError } from "@/lib/pages/collab";
import { converting, reportNotes, throwContentRefusal } from "./content-answer";

describe("converting", () => {
  it("asks to try again only when there was no time", async () => {
    for (const code of ["conversion_busy", "conversion_timeout"] as const) {
      await expect(
        converting(Promise.reject(new ConversionError(code))),
      ).rejects.toMatchObject({
        init: { status: 503, code: "unavailable", retryAfter: 5 },
      });
    }
    const failed = new ConversionError("conversion_failed");
    await expect(converting(Promise.reject(failed))).rejects.toBe(failed);
  });
});

describe("the answer to a write", () => {
  it("quotes nothing of the content", () => {
    const notes = [
      { code: "image_as_link" as const, line: 3, value: "https://a.test/x" },
    ];
    expect(reportNotes({ changes: [], notes, omittedNotes: 0 })).toEqual({
      notes: [{ code: "image_as_link", line: 3 }],
      omittedNotes: 0,
    });
  });

  it("names the blocks that break a limit", () => {
    const issue = { path: [], blockId: "abcdefghijkl", limit: 10 };
    expect(() =>
      throwContentRefusal({
        status: "refused",
        error: {
          code: "invalid_result",
          issues: [{ code: "too_deep", ...issue }],
        },
      }),
    ).toThrow(
      expect.objectContaining({
        init: expect.objectContaining({
          status: 422,
          code: "too_deep",
          blocks: ["abcdefghijkl"],
        }),
      }),
    );
  });
});
