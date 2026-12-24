import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeFieldFromForm,
  conversionMessage,
  convertFieldFromForm,
} from "@/app/_ui/field-actions";

const fields = vi.hoisted(() => ({
  previewConversion: vi.fn(),
  convertField: vi.fn(),
  changeField: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/fields", () => ({
  ...fields,
  FIELD_TYPES: ["text", "number", "person"],
}));
vi.mock("next/cache", () => ({ refresh: fields.refresh }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: async () => "who" }));

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    workspaceId: "w",
    fieldId: "f",
    to: "number",
    ...entries,
  })) {
    data.append(name, value);
  }
  return data;
};
const shown = { preview: {}, items: [], next: null, later: false } as never;
const previous = {
  attempt: 1,
  tone: "info" as const,
  message: "",
  target: "number" as const,
  shown,
};

beforeEach(() => vi.resetAllMocks());

describe("conversionMessage", () => {
  it.each([
    [{ status: "outdated" }, "Vorschau neu zu laden"],
    [{ status: "unconfirmed" }, "Setze den Haken"],
    [{ status: "hidden_options" }, "Owner des Workspace"],
    [{ status: "archived" }, "Hole es zurück"],
    [{ status: "same_type" }, "Lade die Seite neu"],
    [{ status: "not_convertible", targets: [] }, "neues Feld an"],
    [{ status: "not_convertible", targets: ["text"] }, "anderen Zieltyp"],
    [{ status: "totp_required" }, "Zwei-Faktor"],
    [{ status: "forbidden" }, "NEIN"],
    [{ status: "not_found" }, "Lade die Seite neu"],
  ] as const)("explains %o", (refusal, expected) => {
    expect(conversionMessage(refusal as never, "NEIN")).toContain(expected);
  });
});

describe("changeFieldFromForm", () => {
  const entries = {
    version: "1",
    name: "A",
    baseName: "A",
    description: "one\r\ntwo",
    baseDescription: "",
  };

  it("saves name and description with plain line breaks", async () => {
    fields.changeField.mockResolvedValue({ status: "changed" });
    await changeFieldFromForm(null, form({ intent: "save", ...entries }), "");
    expect(fields.changeField.mock.calls[0]![3]).toEqual({
      version: 1,
      name: "A",
      description: "one\ntwo",
    });
  });

  it("keeps what was changed after a conflict", async () => {
    fields.changeField.mockResolvedValue({ status: "version_conflict" });
    const state = await changeFieldFromForm(
      null,
      form({ intent: "save", ...entries }),
      "",
    );
    expect(state!.form).toEqual({ description: "one\ntwo" });
  });

  it("leaves the description alone when archiving", async () => {
    fields.changeField.mockResolvedValue({ status: "changed" });
    await changeFieldFromForm(
      null,
      form({ intent: "archive", ...entries }),
      "",
    );
    expect(fields.changeField.mock.calls[0]![3]).toEqual({
      version: 1,
      archived: true,
    });
  });
});

describe("convertFieldFromForm", () => {
  it("previews without converting and keeps the target", async () => {
    fields.previewConversion.mockResolvedValue({
      status: "ok",
      preview: { type: "number" },
      items: [],
      next: null,
    });
    const state = await convertFieldFromForm(
      null,
      form({ intent: "preview" }),
      "",
    );
    expect(state).toMatchObject({ target: "number", attempt: 1 });
    expect(state!.shown!.later).toBe(false);
    expect(fields.convertField).not.toHaveBeenCalled();
  });

  it("asks for the page behind the cursor", async () => {
    fields.previewConversion.mockResolvedValue({ status: "forbidden" });
    const state = await convertFieldFromForm(
      previous,
      form({ intent: "next", afterName: "a", afterId: "i" }),
      "NEIN",
    );
    expect(fields.previewConversion.mock.calls[0]![3]).toMatchObject({
      after: { name: "a", id: "i" },
    });
    expect(state!.shown).toBe(shown);
  });

  it("does not go on with another state than the pages before", async () => {
    fields.previewConversion.mockResolvedValue({
      status: "ok",
      preview: { type: "number", state: "new" },
      items: [],
      next: null,
    });
    const next = (state: string) =>
      convertFieldFromForm(
        previous,
        form({ intent: "next", afterName: "a", afterId: "i", state }),
        "",
      );
    expect(await next("old")).toMatchObject({
      tone: "error",
      message: expect.stringContaining("Vorschau neu zu laden"),
    });
    expect((await next("old"))!.shown).toBeUndefined();
    expect((await next("new"))!.shown!.later).toBe(true);
  });

  it.each([
    [{ state: "s" }, undefined],
    [{ state: "s", emptied: "2" }, 2],
  ])("passes on only what was confirmed: %o", async (entries, emptied) => {
    fields.convertField.mockResolvedValue({ status: "unconfirmed" });
    const state = await convertFieldFromForm(
      previous,
      form({ intent: "convert", ...entries }),
      "",
    );
    expect(fields.convertField.mock.calls[0]![3]).toEqual({
      type: "number",
      state: "s",
      emptied,
    });
    expect(state).toMatchObject({ tone: "error", shown });
  });

  it("drops an outdated preview", async () => {
    fields.convertField.mockResolvedValue({ status: "outdated" });
    const state = await convertFieldFromForm(
      previous,
      form({ intent: "convert", state: "s" }),
      "",
    );
    expect(state).toMatchObject({ target: "number", shown: undefined });
    expect(fields.refresh).toHaveBeenCalled();
  });

  it("says what was converted", async () => {
    fields.convertField.mockResolvedValue({
      status: "converted",
      converted: 1,
      emptied: 2,
    });
    const state = await convertFieldFromForm(
      previous,
      form({ intent: "convert", state: "s", emptied: "2" }),
      "",
    );
    expect(state!.message).toBe("Umgewandelt. Übernommen: 1, geleert: 2.");
  });
});
