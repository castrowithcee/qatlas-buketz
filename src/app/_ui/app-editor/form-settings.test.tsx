// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppBlock, AppPage } from "@/lib/apps/format";
import { NAME, ORDERS } from "../apps/test-app";
import { BLOCK_KINDS } from "./kinds";
import { options, WINES } from "./test-draft";

const found = vi.hoisted(() => ({ entries: vi.fn() }));
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/part-actions",
  () => ({ findEntriesAction: found.entries }),
);
afterEach(cleanup);

const page: AppPage = {
  ...{ id: "tttttttttttt", name: "Weine", kind: "list", tableId: WINES },
  blocks: [],
};
const kind = (id: string) => BLOCK_KINDS.find((one) => one.id === id)!;
const table = options.tables[0]!;
const rule = {
  ...{ id: "r1", label: "Inventur anstoßen", tableId: WINES },
  ...{ fieldId: "f", usable: false },
};

const today: AppPage = {
  ...{ id: "hhhhhhhhhhhh", name: "Heute", kind: "free", blocks: [] },
};
const MAKERS = "20000000-0000-4000-8000-000000000002";
const entries = [
  { id: "e1", tableId: WINES, name: "Riesling" },
  { id: "e2", tableId: MAKERS, name: "Sander" },
];

describe("a new form and button", () => {
  it("asks for the first fields and for all that the table demands", () => {
    const many = Array.from({ length: 8 }, (_, at) => ({
      ...table.fields[0]!,
      id: `f${at}`,
      demanded: at === 7,
    }));
    const made = kind("form").create(page, {
      ...options,
      tables: [{ ...table, fields: many }],
    });
    expect(made).toMatchObject({ title: "Neuer Eintrag", tableId: WINES });
    expect(
      (made as { fields: { fieldId: string }[] }).fields.map((f) => f.fieldId),
    ).toEqual(["f0", "f1", "f2", "f3", "f4", "f5", "f7"]);
  });

  it("takes the first rule of the table of the page, or says why there is none", () => {
    expect(kind("button").create(page, options)).toContain("Regeln legst du");
    expect(kind("button").create(page, { ...options, rules: [rule] })).toEqual({
      type: "button",
      ruleId: "r1",
      label: "Inventur anstoßen",
    });
  });

  it("binds a button to an entry where none is chosen, or says why it cannot", () => {
    const create = (more: Partial<typeof options>) =>
      kind("button").create(today, { ...options, ...more });
    expect(create({})).toContain("noch keine Regel mit Knopf");
    expect(create({ rules: [rule] })).toBe(
      "„Weine“ hat noch keinen Eintrag, auf den ein Knopf wirken kann.",
    );
    expect(
      create({ rules: [{ ...rule, id: "r0", tableId: "t" }, rule], entries }),
    ).toEqual({
      ...{ type: "button", ruleId: "r1", entryId: "e1" },
      label: "Inventur anstoßen",
    });
  });
});

let latest: AppBlock;
function Settings({
  start,
  of = page,
  ...more
}: {
  start: AppBlock;
  of?: AppPage;
} & Partial<typeof options>) {
  const [block, setBlock] = useState(start);
  useEffect(() => {
    latest = block;
  });
  const Shown = kind(block.type).Settings!;
  return (
    <Shown
      {...{ block, page: of }}
      options={{ ...options, rules: [rule], ...more }}
      ownFields={new Set()}
      onChange={(change) => setBlock(change)}
    />
  );
}
const frame = { id: "bbbbbbbbbbbb", x: 0, y: 0, w: 5, h: 7 };

describe("the settings of a form", () => {
  const form: AppBlock = {
    ...frame,
    type: "form",
    tableId: WINES,
    fields: [{ fieldId: NAME }, { fieldId: ORDERS }],
    presets: [{ fieldId: table.fields[2]!.id, value: 3 }],
  };

  it("orders the fields, and never has a field both asked for and preset", () => {
    render(<Settings start={form} />);
    fireEvent.click(screen.getByRole("button", { name: "Name nach unten" }));
    expect(latest).toMatchObject({
      fields: [{ fieldId: ORDERS }, { fieldId: NAME }],
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Preis" }));
    expect(latest).toMatchObject({
      fields: [
        { fieldId: ORDERS },
        { fieldId: NAME },
        { fieldId: table.fields[2]!.id },
      ],
    });
    expect("presets" in latest && latest.presets).toBeFalsy();
  });

  it("sets labels, what is required and fixed values, and warns of links", () => {
    render(<Settings start={{ ...form, presets: undefined }} />);
    expect(screen.getByText(/sieht die Namen der verknüpften/)).toBeTruthy();
    fireEvent.change(
      screen.getByRole("textbox", { name: "Beschriftung für Name" }),
      { target: { value: "Titel" } },
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Name ist Pflicht" }));
    fireEvent.change(
      screen.getByRole("combobox", { name: "Vorgabe hinzufügen" }),
      { target: { value: table.fields[1]!.id } },
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Weingut" }), {
      target: { value: "Sander" },
    });
    expect(latest).toMatchObject({
      fields: [{ label: "Titel", required: true }, {}],
      presets: [{ fieldId: table.fields[1]!.id, value: "Sander" }],
    });
  });

  it("keeps a fixed value that does not fit its field out of the draft", () => {
    const at = table.fields[1]!.id;
    const fields = table.fields.map((one) =>
      one.id === at ? { ...one, type: "url" as const } : one,
    );
    render(
      <Settings
        start={{ ...form, presets: [{ fieldId: at, value: "https://a.b" }] }}
        tables={[{ ...table, fields }]}
      />,
    );
    const input = screen.getByRole("textbox", { name: "Weingut" });
    fireEvent.change(input, { target: { value: "htt" } });
    expect(latest).toMatchObject({ presets: [{ value: "https://a.b" }] });
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("warns of a rule that does not run", () => {
    render(
      <Settings
        start={{ ...frame, type: "button", ruleId: "r1", label: "Los" }}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "läuft gerade nicht",
    );
  });
});

describe("the settings of a button without a chosen entry", () => {
  const button: AppBlock = {
    ...frame,
    ...{ type: "button", ruleId: "r1", entryId: "e1", label: rule.label },
  };
  const rules = [
    rule,
    { ...rule, id: "r2", label: "Melden", tableId: MAKERS },
    { ...rule, id: "r3", label: "Leeren", tableId: "none" },
  ];
  const tables = [table, { ...table, id: MAKERS, name: "Weingüter" }];
  const show = () =>
    render(
      <Settings start={button} of={today} {...{ rules, entries, tables }} />,
    );
  const select = () =>
    screen.getByRole("combobox", { name: "Löst diese Regel aus" });

  it("takes an entry of the table of another rule along, and none without one", () => {
    show();
    expect(
      within(select())
        .getAllByRole("option")
        .map(({ textContent }) => textContent)
        .slice(0, 2),
    ).toEqual(["Inventur anstoßen (Weine)", "Melden (Weingüter)"]);
    fireEvent.change(select(), { target: { value: "r2" } });
    expect(latest).toMatchObject({ ruleId: "r2", entryId: "e2" });
    expect(latest).toMatchObject({ label: "Melden" });
    expect(screen.getByText("Sander")).toBeTruthy();
    fireEvent.change(select(), { target: { value: "r3" } });
    expect(latest).toMatchObject({ ruleId: "r2", entryId: "e2" });
    expect(screen.getByText(/hat noch keinen Eintrag/)).toBeTruthy();
  });

  it("keeps its entry until another one is found by its name", async () => {
    found.entries.mockResolvedValue({
      hits: [{ id: "e9", name: "Silvaner" }],
      more: false,
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Riesling entfernen" }));
    expect(latest).toMatchObject({ entryId: "e1" });
    expect(screen.getByText(/bleibt es bei „Riesling“/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Eintrag auswählen" }));
    fireEvent.click(await screen.findByText("Silvaner"));
    expect(latest).toMatchObject({ entryId: "e9" });
    expect(found.entries).toHaveBeenCalledWith(options.baseId, WINES, "");
    expect(
      screen.getByRole("button", { name: "Silvaner entfernen" }),
    ).toBeTruthy();
  });
});
