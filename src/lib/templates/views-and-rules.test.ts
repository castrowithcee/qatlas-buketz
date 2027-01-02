import { describe, expect, it } from "vitest";
import type { FieldType } from "@/lib/fields/value";
import type { StoredViewOptions } from "@/lib/views/rules";
import type { PartRule } from "./parts";
import {
  isPersonalRule,
  ruleWithIds,
  viewWithIds,
  viewWithoutPeople,
} from "./views-and-rules";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const [PERSON, LABEL, OPTION, PROJECT, NEW_LABEL, NEW_OPTION] = [
  1, 2, 3, 4, 12, 13,
].map(id) as [string, string, string, string, string, string];
const FIELD = { person: id(20), date: id(21), select: id(22), text: id(23) };
const NEW_SELECT = id(32);
const types = new Map<string, FieldType>([
  [FIELD.person, "person"],
  [FIELD.date, "date"],
  [FIELD.select, "single_select"],
  [FIELD.text, "text"],
]);
const ids = new Map([
  [LABEL, NEW_LABEL],
  [OPTION, NEW_OPTION],
  [FIELD.select, NEW_SELECT],
]);
const view = (options: Partial<StoredViewOptions>) =>
  ({
    ...{ group: "abschnitt", sort: "reihenfolge", descending: false },
    ...{ columns: "status", filters: {}, fields: null, ...options },
  }) as StoredViewOptions;
const filtered = (filters: Record<string, string[]>) => view({ filters });

describe("a view in a template", () => {
  it("keeps everything but certain people and days", () => {
    const kept = filtered({
      zustaendig: ["ich", "niemand"],
      deadline: ["ueberfaellig"],
      [`feld.${FIELD.text}`]: ["2026-01-01"],
    });
    expect(viewWithoutPeople(kept, types)).toEqual(kept);
    expect(
      viewWithoutPeople(filtered({ zustaendig: ["ich", PERSON] }), types),
    ).toEqual(filtered({ zustaendig: ["ich"] }));
  });

  it("goes when it would show something else", () => {
    for (const filters of [
      { zustaendig: [PERSON] },
      { agent: [PERSON] },
      { deadline: ["2026-12-31"] },
      { [`feld.${FIELD.person}`]: [PERSON] },
      { [`feld.${FIELD.date}`]: ["2026-12-31"] },
    ] as Record<string, string[]>[]) {
      expect(viewWithoutPeople(filtered(filters), types)).toBeNull();
    }
  });

  it("names the entries and fields of today", () => {
    const old = view({
      group: `feld.${FIELD.select}`,
      filters: {
        etikett: [LABEL, "ohne"],
        [`feld.${FIELD.select}`]: [OPTION],
      },
      fields: ["status", `feld.${FIELD.select}`, `feld.${FIELD.text}`],
      widths: { [`feld.${FIELD.select}`]: 100, [`feld.${FIELD.text}`]: 90 },
    });
    expect(viewWithIds(old, types, ids)).toEqual(
      view({
        group: `feld.${NEW_SELECT}`,
        filters: {
          etikett: [NEW_LABEL, "ohne"],
          [`feld.${NEW_SELECT}`]: [NEW_OPTION],
        },
        fields: ["status", `feld.${NEW_SELECT}`],
        widths: { [`feld.${NEW_SELECT}`]: 100 },
      }),
    );
  });

  it("names an entry once that stands for two", () => {
    const both = new Map([
      [LABEL, NEW_LABEL],
      [OPTION, NEW_LABEL],
    ]);
    expect(
      viewWithIds(
        filtered({ status: [LABEL, OPTION], typ: [OPTION, "ohne"] }),
        types,
        both,
      ),
    ).toEqual(filtered({ status: [NEW_LABEL], typ: [NEW_LABEL, "ohne"] }));
  });

  it("goes without an entry or field that decides what it shows", () => {
    for (const options of [
      { filters: { etikett: [LABEL, PERSON] } },
      { filters: { [`feld.${FIELD.text}`]: ["a"] } },
      { sort: `feld.${FIELD.text}` },
      { group: `feld.${FIELD.text}` },
    ]) {
      expect(viewWithIds(view(options), types, ids)).toBeNull();
    }
  });
});

const created = { type: "task.created" } as const;
const rule = (
  action: PartRule["action"],
  trigger: PartRule["trigger"] = created,
): PartRule => ({ trigger, action });
const nobody = { type: "notify", accountId: null } as const;

describe("a rule in a template", () => {
  it("stays unless it counts for certain people, days or a webhook", () => {
    for (const kept of [
      rule(nobody),
      rule({ type: "set_field", field: "assignee", value: null }),
      rule({ type: "set_field", field: "priority", value: "high" }),
      rule({ type: "create_task", projectId: PROJECT, title: "{Name}" }),
      rule(nobody, { type: "task.field_changed", field: "assignee" }),
      rule(nobody, {
        type: "task.field_changed",
        field: `customFields.${FIELD.date}`,
        value: null,
      }),
    ]) {
      expect(isPersonalRule(kept, types)).toBe(false);
    }
    for (const personal of [
      rule({ type: "notify", accountId: PERSON }),
      rule({ type: "call_webhook", webhookId: PERSON }),
      rule({ type: "set_field", field: "assignee", value: PERSON }),
      rule({
        type: "set_field",
        field: `customFields.${FIELD.date}`,
        value: "2026-01-01",
      }),
      rule({
        type: "create_task",
        projectId: null as unknown as string,
        title: "Neu",
      }),
      rule(nobody, {
        type: "task.field_changed",
        field: "assignee",
        value: PERSON,
      }),
    ]) {
      expect(isPersonalRule(personal, types)).toBe(true);
    }
  });

  it("names the entries and fields of today or goes", () => {
    const old = rule(
      { type: "set_field", field: "labels", value: [LABEL] },
      {
        type: "task.field_changed",
        field: `customFields.${FIELD.select}`,
        value: OPTION,
      },
    );
    expect(ruleWithIds(old, types, ids)).toEqual(
      rule(
        { type: "set_field", field: "labels", value: [NEW_LABEL] },
        {
          type: "task.field_changed",
          field: `customFields.${NEW_SELECT}`,
          value: NEW_OPTION,
        },
      ),
    );
    expect(ruleWithIds(old, types, new Map([[LABEL, NEW_LABEL]]))).toBeNull();
    const status = { type: "task.status_changed", value: PERSON } as const;
    expect(ruleWithIds(rule(nobody, status), types, ids)).toBeNull();
    const everyStatus = rule(nobody, { type: "task.status_changed" });
    expect(ruleWithIds(everyStatus, types, ids)).toEqual(everyStatus);
  });
});
