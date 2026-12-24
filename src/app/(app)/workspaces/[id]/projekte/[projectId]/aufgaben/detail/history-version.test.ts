import { describe, expect, it } from "vitest";
import type { TaskVersion } from "@/lib/tasks";
import { versionOfEntry } from "./history-version";

const ada = {
  type: "account" as const,
  tokenName: null,
  account: { id: "a", name: "Ada" },
};
const agent = { ...ada, type: "agent" as const, tokenName: "Nachtlauf" };
const version = (
  number: number,
  createdAt: string | null,
  description: string,
  author: TaskVersion["author"] = ada,
): TaskVersion => ({
  number,
  title: "T",
  description,
  author,
  actors: author ? [author] : [],
  createdAt,
});
const entry = {
  field: "description",
  actor: ada,
  createdAt: "2027-03-01T10:00:00.000Z",
  newValue: { length: 3 },
};

describe("versionOfEntry", () => {
  it("takes the first matching version written from the time of the entry on", () => {
    const versions = [
      version(4, "2027-03-01T10:00:00.030Z", "xyz"),
      version(3, "2027-03-01T10:00:00.020Z", "neu"),
      version(2, "2027-03-01T10:00:00.010Z", "neu", agent),
      version(1, "2027-03-01T09:00:00.000Z", "alt"),
    ];
    expect(versionOfEntry(entry, versions)).toBe(3);
  });

  it("knows the version of a new title and of a new task by the title", () => {
    const versions = [
      { ...version(2, "2027-03-01T10:00:00.010Z", "neu"), title: "Neu" },
      version(1, "2027-03-01T10:00:00.005Z", "neu"),
    ];
    for (const [field, newValue, number] of [
      ["title", "Neu", 2],
      ["created", "T", 1],
      ["title", "Anders", undefined],
    ] as const) {
      expect(versionOfEntry({ ...entry, field, newValue }, versions)).toBe(
        number,
      );
    }
  });

  it("finds none for another length, an unknown time or a much later text", () => {
    expect(
      versionOfEntry(entry, [
        version(1, "2027-03-01T10:00:00.010Z", "länger"),
        version(2, null, "neu"),
        version(3, "2027-03-02T10:00:00.000Z", "neu"),
      ]),
    ).toBeUndefined();
  });
});
