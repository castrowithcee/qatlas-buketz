import { describe, expect, it } from "vitest";
import type { ComparedItem } from "./comparison";
import { countPage, nothingCounted, reconcilePage } from "./count";

const current: ComparedItem["current"] = {
  id: "1",
  title: "A",
  version: 1,
  type: "t",
  labels: ["t"],
  customFields: {},
  parentId: null,
  revision: 1,
  sha256: null,
};
const moved: ComparedItem["changes"] = [
  { field: "parent", oldValue: null, newValue: "p", changedInBuketz: true },
];
const page = {
  kind: "page" as const,
  objectId: "1" as string | null,
  current,
  changes: [] as ComparedItem["changes"],
  isSubpage: true,
  links: { source: 3, buketz: 2 },
};

describe("the reconciliation of an import", () => {
  it("tells what is there from what is not", () => {
    expect(reconcilePage(page)).toBe("complete");
    expect(reconcilePage({ ...page, changes: moved })).toBe("different");
    expect(reconcilePage({ ...page, current: undefined })).toBe("trashed");
    expect(reconcilePage({ ...page, objectId: null, current: undefined })).toBe(
      "missing",
    );
  });

  it("counts a page at another place as there, but not in the tree", () => {
    const total = nothingCounted();
    countPage(total, page);
    countPage(total, { ...page, changes: moved });
    countPage(total, { ...page, objectId: null, current: undefined });
    countPage(total, {
      ...page,
      kind: "file",
      isSubpage: false,
      links: { source: 0, buketz: 0 },
    });
    expect(total).toEqual({
      pages: { source: 3, buketz: 2, different: 1, missing: 1, trashed: 0 },
      files: { source: 1, buketz: 1, different: 0, missing: 0, trashed: 0 },
      subpages: { source: 3, buketz: 1 },
      links: { source: 9, buketz: 6 },
      absent: { pages: 0, files: 0, trashed: 0 },
    });
  });
});
