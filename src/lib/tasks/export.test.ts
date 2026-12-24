import { describe, expect, it } from "vitest";
import { exportedEntry } from "./index";

const FIELD = "0b0c9a52-6f0e-4f0a-8f5b-000000000001";
const PERSON = { id: "0b0c9a52-6f0e-4f0a-8f5b-000000000002", name: "Ada" };
const people = new Map([[PERSON.id, PERSON]]);
const entry = (field: string, oldValue: unknown, newValue: unknown) => ({
  id: "e",
  field,
  oldValue,
  newValue,
  hidden: false,
  actor: { type: "account" as const, tokenName: null, account: PERSON },
  createdAt: "2026-01-01T00:00:00.000Z",
  automation: null,
});

describe("an entry of the history in the export", () => {
  it("names accounts, and nothing else that looks like one", () => {
    expect(
      exportedEntry(entry("assignee", null, PERSON.id), new Map(), people),
    ).toEqual(entry("assignee", null, PERSON));
    const custom = entry(`customFields.${FIELD}`, "before", PERSON.id);
    expect(
      exportedEntry(custom, new Map([[FIELD, "person" as const]]), people),
    ).toEqual({ ...custom, newValue: PERSON });
    expect(
      exportedEntry(custom, new Map([[FIELD, "text" as const]]), people),
    ).toEqual(custom);
    const title = entry("title", PERSON.id, "B");
    expect(exportedEntry(title, new Map(), people)).toEqual(title);
  });

  it("tells nothing of a custom field that is not visible", () => {
    const hidden = exportedEntry(
      entry(`customFields.${FIELD}`, "secret", PERSON.id),
      new Map(),
      people,
    );
    expect(hidden).toEqual({
      ...entry("customFields", null, null),
      hidden: true,
    });
  });
});
