import { describe, expect, it, vi } from "vitest";
import type { BaseFieldType } from "@/lib/fields/value";
import { editSecretOf, hashEditSecret, isEditSecret } from "./edit-link";
import type { ToldValues } from "./entry-state";
import { checkOwnChange } from "./public-own-entry";

vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [NAME, COUNT, WHO, WINE, STATE, NOTE] = [
  ...[id(1), id(2), id(3), id(4), id(5), id(6)],
] as [string, string, string, string, string, string];
const [OPEN, FORMER, RIESLING, BARBERA] = [
  ...[id(81), id(82), id(50), id(51)],
] as [string, string, string, string];
const field = (
  fieldId: string,
  type: BaseFieldType,
  asked: boolean | null,
  required = false,
) => ({
  ...{ id: fieldId, type, asked, multiple: null, required },
  ...{ defaultValue: "Vorgabe", conversionId: null },
});
const rules = {
  fields: [
    field(NAME, "text", true),
    field(COUNT, "number", false),
    field(WHO, "person", false),
    field(WINE, "link", true),
    field(STATE, "single_select", false, true),
    field(NOTE, "text", null),
  ],
  options: { [STATE]: [OPEN] },
};
const told: ToldValues = {
  [NAME]: "Clara",
  [COUNT]: 2,
  [WINE]: [{ id: RIESLING, name: "Riesling" }],
  [STATE]: { id: FORMER, name: "Früher", color: "red" },
};
const same = {
  ...{ [NAME]: "Clara", [COUNT]: 2, [WINE]: [RIESLING], [STATE]: FORMER },
};
const check = (values: Record<string, unknown>, of = told) =>
  checkOwnChange(rules, of, values);

describe("a change of what somebody has sent", () => {
  it("is what differs, and what is not named is empty then", () => {
    expect(check(same)).toEqual({ status: "ok", values: {}, links: {} });
    expect(
      check({
        ...{ [NAME.toUpperCase()]: "Clara H.", [STATE]: OPEN },
        [WINE]: [BARBERA],
      }),
    ).toEqual({
      status: "ok",
      values: { [NAME]: "Clara H.", [COUNT]: null, [STATE]: OPEN },
      links: { [WINE]: [BARBERA] },
    });
  });

  it("keeps what the form requires, also where it was empty before", () => {
    for (const fieldId of [NAME, WINE, STATE]) {
      const refused = { status: "invalid_value", fieldId };
      expect(check({ ...same, [fieldId]: null })).toEqual(refused);
    }
    expect(check({ ...same, [WINE]: [] }, { ...told, [WINE]: [] })).toEqual({
      ...{ status: "invalid_value", fieldId: WINE },
    });
  });

  it("takes neither a person nor anything that the form does not ask for", () => {
    for (const [fieldId, value] of [
      ...[[WHO, id(9)] as const, [WHO, null] as const, [NOTE, "x"] as const],
      ...[["__proto__", "x"] as const, ["constructor", "x"] as const],
      ...[[COUNT, "zwei"] as const, [STATE, id(83)] as const],
    ]) {
      const values = JSON.parse(
        JSON.stringify(same).replace(
          /}$/,
          `,${JSON.stringify(fieldId)}:${JSON.stringify(value)}}`,
        ),
      ) as Record<string, unknown>;
      expect(check(values), fieldId).toEqual({
        ...{ status: "invalid_value", fieldId },
      });
    }
  });
});

describe("the secret of a link", () => {
  it("is the same for the same request, long and not to be read from its hash", () => {
    const secret = editSecretOf("a");
    expect(secret).toBe(editSecretOf("a"));
    expect(secret).not.toBe(editSecretOf("b"));
    expect(isEditSecret(secret)).toBe(true);
    expect(Buffer.from(secret, "base64url")).toHaveLength(32);
    expect(hashEditSecret(secret)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashEditSecret(secret)).not.toContain(secret);
    vi.stubEnv("BETTER_AUTH_SECRET", "y".repeat(32));
    expect(editSecretOf("a")).not.toBe(secret);
    for (const wrong of ["", "x", `${secret}x`, `${secret.slice(1)}.`]) {
      expect(isEditSecret(wrong), wrong).toBe(false);
    }
  });
});
