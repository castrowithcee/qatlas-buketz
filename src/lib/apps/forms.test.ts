import { describe, expect, it } from "vitest";
import type { BaseFieldType } from "@/lib/fields/value";
import { checkForm, type FormRules } from "./forms";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, OTHER, OPEN, DONE] = [id(91), id(92), id(81), id(82)];
const [NAME, COUNT, WHO, WINE, STATE, NOTE, MUST] = [
  ...[id(1), id(2), id(3), id(4), id(5), id(6), id(7)],
] as [string, string, string, string, string, string, string];
const field = (
  fieldId: string,
  type: BaseFieldType,
  asked: boolean | null,
  more: Partial<FormRules["fields"][number]> = {},
) => ({
  ...{ id: fieldId, type, asked, multiple: null, required: false },
  ...{ defaultValue: null, conversionId: null, ...more },
});
const rules = (...more: FormRules["fields"]): FormRules => ({
  fields: [
    field(NAME, "text", true, { defaultValue: "Vorgabe" }),
    field(COUNT, "number", false, { defaultValue: 6 }),
    field(WHO, "person", false, { defaultValue: OTHER }),
    field(WINE, "link", false, { multiple: false }),
    field(STATE, "single_select", null, { required: true }),
    field(NOTE, "text", null, { defaultValue: "Aus der Tabelle" }),
    ...more,
  ],
  options: { [STATE]: [OPEN] },
  accounts: [OTHER],
  presets: { [STATE]: OPEN },
});
const check = (values: Record<string, unknown>, of = rules()) =>
  checkForm(of, values, ME);

describe("a form that is sent", () => {
  it("writes what was filled in, its fixed values and the defaults of the table", () => {
    expect(
      check({ [NAME.toUpperCase()]: "Riesling", [WHO]: ME, [WINE]: [id(50)] }),
    ).toEqual({
      status: "ok",
      values: {
        ...{ [NAME]: "Riesling", [WHO]: ME, [COUNT]: 6 },
        ...{ [STATE]: OPEN, [NOTE]: "Aus der Tabelle" },
      },
      links: { [WINE]: [id(50)] },
    });
    // null stays empty.
    expect(check({ [NAME]: "a", [COUNT]: null, [WHO]: null })).toMatchObject({
      values: { [COUNT]: null, [WHO]: null },
    });
    expect(check({ [NAME]: "a" })).toMatchObject({ values: { [WHO]: OTHER } });
  });

  it("answers a fixed value like a field that never was", () => {
    const refused = [STATE, NOTE, id(99), "__proto__"].map((fieldId) => {
      const answer = check({ [NAME]: "a", [fieldId]: DONE });
      expect(answer).toMatchObject({ status: "invalid_value", fieldId });
      return JSON.stringify(answer).replace(fieldId, "");
    });
    expect(new Set(refused).size).toBe(1);
  });

  it("takes nothing for what it requires, not even a default", () => {
    for (const values of [{}, { [NAME]: null }, { [NAME]: "  " }]) {
      expect(check(values)).toEqual({
        ...{ status: "invalid_value", fieldId: NAME },
        message: "The field is required.",
      });
    }
    const linked = rules();
    linked.fields.find(({ id }) => id === WINE)!.asked = true;
    for (const values of [{}, { [WINE]: null }, { [WINE]: [] }]) {
      expect(check({ [NAME]: "a", ...values }, linked)).toMatchObject({
        ...{ status: "invalid_value", fieldId: WINE },
      });
    }
    expect(check({ [NAME]: "a", [WINE]: [id(50)] }, linked).status).toBe("ok");
  });

  it("takes only the own account as a person, not the one of the default", () => {
    for (const person of [OTHER, id(77), "ich", 5]) {
      expect(check({ [NAME]: "a", [WHO]: person })).toEqual({
        ...{ status: "invalid_value", fieldId: WHO },
        message: "Expected the id of your own account.",
      });
    }
  });

  it("tells of nothing that the table lacks besides what is asked", () => {
    const must = field(MUST, "text", null, { required: true });
    expect(check({ [NAME]: "a" }, rules(must))).toEqual({
      status: "unavailable",
    });
    const closed = { ...rules(), options: {} };
    expect(check({ [NAME]: "a" }, closed)).toEqual({ status: "unavailable" });
  });
});
