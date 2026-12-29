import { describe, expect, it } from "vitest";
import type { PageHistoryEntry } from "@/lib/pages";
import { pageHistoryItem } from "./page-history-data";

const entry = (rest: Partial<PageHistoryEntry>): PageHistoryEntry => ({
  number: 4,
  title: "Neu",
  labels: ["l"],
  type: "plan",
  customFields: {},
  reason: "change",
  name: null,
  format: null,
  revision: null,
  actors: [],
  createdAt: "2026-12-24T11:00:00.000Z",
  hasContent: false,
  isFirst: false,
  before: { title: "Neu", labels: ["l"], type: "plan", customFields: {} },
  ...rest,
});
const item = (rest: Partial<PageHistoryEntry>) =>
  pageHistoryItem(entry(rest), (id) => id.toUpperCase());

describe("pageHistoryItem", () => {
  it("names the title before and after, and the labels that came and went", () => {
    const before = {
      title: "Alt",
      labels: ["m", "n"],
      type: "bericht",
      customFields: {},
    };
    expect(item({ before })).toMatchObject({
      kind: "details",
      text: "hat den Titel von „Alt“ auf „Neu“ geändert und das Etikett „L“ hinzugefügt und die Etiketten „M“, „N“ entfernt",
      version: undefined,
    });
  });

  it("names only the labels that changed", () => {
    const before = {
      title: "Neu",
      labels: ["l", "m"],
      type: "plan",
      customFields: {},
    };
    expect(item({ before })).toMatchObject({
      text: "hat das Etikett „M“ entfernt",
    });
  });

  it("tells of values that changed", () => {
    const before = {
      ...{ title: "Neu", labels: ["l"], type: "plan" },
      customFields: { f: ["a", "b"] },
    };
    expect(item({ before })).toMatchObject({
      text: "hat Eigenschaften geändert",
    });
    const customFields = { f: ["a", "b"] };
    expect(
      item({ before: { ...before, title: "Alt" }, customFields }),
    ).toMatchObject({ text: "hat den Titel von „Alt“ auf „Neu“ geändert" });
  });

  it("lets only an entry with content be compared", () => {
    expect(item({ isFirst: true, before: null })).toMatchObject({
      kind: "content",
      text: "hat die Seite angelegt",
      version: undefined,
      alone: true,
    });
    expect(item({ hasContent: true, reason: "agent" })).toMatchObject({
      kind: "content",
      text: "hat die Seite bearbeitet",
      note: "Änderung eines Agenten",
      version: 4,
      alone: false,
    });
    expect(
      item({ hasContent: true, reason: "requested", name: "Abnahme" }),
    ).toMatchObject({ note: "Von Hand gesichert: Abnahme", alone: true });
  });

  it("takes an entry behind a hidden one neither for the first nor for more than it is", () => {
    expect(item({ before: null })).toMatchObject({
      kind: "details",
      text: "hat den Titel oder die Etiketten geändert",
      alone: false,
    });
    expect(item({ hasContent: true, before: null })).toMatchObject({
      kind: "content",
      text: "hat die Seite bearbeitet",
      version: 4,
    });
  });
});
