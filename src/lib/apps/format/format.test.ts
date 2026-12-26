import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EntryField } from "@/lib/bases/entry";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import type { BaseFieldType } from "@/lib/fields/value";
import { createBlockId } from "@/lib/pages/format/ids";
import {
  APP_FORMAT_VERSION,
  appViewsSchema,
  bytesOf,
  copyViews,
  EMPTY_APP,
  findGaps,
  firstOverlap,
  MAX_APP_BYTES,
  MAX_BLOCKS,
  MAX_PAGES,
  readApp,
  refusedGaps,
  showApp,
  upgrade,
  withoutGaps,
  type AppBlock,
  type AppDocument,
  type AppGap,
  type AppPage,
  type AppSource,
  type AppView,
  type Steps,
} from "./index";

const sample = JSON.parse(readFileSync("tests/compat/apps/v1.json", "utf8"));
const UNKNOWN = "0b7f6a52-3f0e-4b8e-9d25-0d4d1f6c1a11";
const read = (input: unknown): AppDocument => {
  const result = readApp(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.app;
};
const stored = read(sample.app);
const views = appViewsSchema.parse(sample.views);
const [today, wines, mine] = stored.pages as [AppPage, ListPage, ListPage];
type ListPage = Extract<AppPage, { kind: "list" }>;
const block = <T extends AppBlock["type"]>(
  { blocks }: AppPage,
  type: T,
  at = 0,
) =>
  blocks.filter(
    (one): one is Extract<AppBlock, { type: T }> => one.type === type,
  )[at]!;

const form = block(today, "form");
/** On a page without a chosen entry, so it has its own. */
const press = block(today, "button");
const [WINES, ORDERS] = [wines.tableId, form.tableId];
const CUSTOMERS = "501a3472-07de-4d91-8694-35e2842ac221";
const [name, stock] = [1, 2].map((at) => block(wines, "field", at).fieldId) as [
  string,
  string,
];
const [customer, account] = mine.own as [string, string];
const [day, state, note] = form.presets!.map(({ fieldId }) => fieldId) as [
  string,
  string,
  string,
];
const [number, ordered, bottles] = form.fields.map(
  ({ fieldId }) => fieldId,
) as [string, string, string];
const open = "6ce3b389-1733-40f1-b2a8-3d43d0524f97";
const [low, late] = Object.keys(views) as [string, string];
const [grant] = mine.visibleTo as [string];

const table = (
  fields: [id: string, type: BaseFieldType][],
  options: Record<string, string[]> = {},
) => {
  const optionIds = new Map(
    Object.entries(options).map(([id, ids]) => [id, new Set(ids)]),
  );
  return {
    fields: fields.map(([id, type]): EntryField => ({ id, type })),
    optionIds,
    choosable: optionIds,
    demanded: new Set<string>(),
    gone: new Set<string>(),
  };
};
/** What the sample is built on. */
const source: AppSource = {
  tables: new Map([
    [
      WINES,
      table([
        [name, "text"],
        [wines.subtitleFieldId!, "text"],
        [stock, "number"],
        [block(wines, "field").fieldId, "file"],
        [block(wines, "linked").fieldId, "link"],
      ]),
    ],
    [
      ORDERS,
      table(
        [
          [number, "text"],
          [customer, "link"],
          [ordered, "link"],
          [bottles, "number"],
          [day, "date"],
          [state, "single_select"],
          [note, "text"],
        ],
        { [state]: [open] },
      ),
    ],
    [CUSTOMERS, table([[account, "person"]])],
  ]),
  links: new Map([
    [customer, CUSTOMERS],
    [ordered, WINES],
  ]),
  views: new Map(Object.entries(views)),
  rules: new Map([
    [block(wines, "button").ruleId, WINES],
    [press.ruleId, WINES],
  ]),
  entries: new Map([[press.entryId!, WINES]]),
  grants: new Set([grant]),
  pictures: new Map(),
};
/** The base with one field of the table gone, or of another type. */
const withField = (
  tableId: string,
  fieldId: string,
  type?: BaseFieldType,
): AppSource => {
  const before = source.tables.get(tableId)!;
  const fields = before.fields.flatMap((field) =>
    field.id !== fieldId ? field : type ? { id: fieldId, type } : [],
  );
  const tables = new Map(source.tables).set(tableId, { ...before, fields });
  return { ...source, tables };
};
const without = (
  kind: "tables" | "views" | "rules" | "entries",
  id: string,
): AppSource => {
  const left = new Map<string, unknown>(source[kind]);
  left.delete(id);
  return { ...source, [kind]: left };
};
const edit = (change: (pages: [AppPage, ListPage, ListPage]) => void) => {
  const copy = structuredClone(stored);
  change(copy.pages as [AppPage, ListPage, ListPage]);
  return copy;
};
const at = (page: AppPage, one: AppBlock | null) => ({
  pageId: page.id,
  blockId: one?.id ?? null,
});

describe("what is stored", () => {
  it("is read as it is and leads nowhere wrong", () => {
    expect(stored).toEqual(sample.app);
    expect(findGaps(stored, source)).toEqual([]);
    expect(read(EMPTY_APP)).toEqual({ version: 1, pages: [] });
  });

  const other = { ...block(today, "text"), id: createBlockId(), y: 40 };
  it.each<
    [string, string, AppPage, AppBlock | null, (pages: AppPage[]) => void]
  >([
    [
      "blocks on each other",
      `Lies on the block ${today.blocks[1]!.id}`,
      today,
      form,
      (pages) => (pages[0]!.blocks[2]!.x = 6),
    ],
    [
      "a block beyond the last column",
      "last column",
      today,
      form,
      (pages) => (pages[0]!.blocks[2]!.w = 6),
    ],
    [
      "a block below the last row",
      "last row",
      today,
      today.blocks[2]!,
      (pages) => (pages[0]!.blocks[2]!.y = 1000),
    ],
    [
      "an id that is used twice",
      "Used twice",
      wines,
      wines.blocks[1]!,
      (pages) => pages[0]!.blocks.push({ ...other, id: wines.blocks[1]!.id }),
    ],
    [
      "a field on a page without a table",
      "Only on a page of kind list",
      today,
      wines.blocks[1]!,
      ([first, second]) =>
        first!.blocks.push({ ...second!.blocks.splice(1, 1)[0]!, y: 40 }),
    ],
    [
      "a button with an entry of its own on a page that has a chosen one",
      "Only on a page of kind free",
      wines,
      block(wines, "button"),
      ([, second]) => (block(second!, "button").entryId = press.entryId),
    ],
    [
      "what the format does not know",
      "Unrecognized key",
      today,
      form,
      (pages) => Object.assign(pages[0]!.blocks[2]!, { colour: "red" }),
    ],
    [
      "a table on a free page",
      "Unrecognized key",
      today,
      null,
      (pages) => Object.assign(pages[0]!, { tableId: ORDERS }),
    ],
    [
      "a field that a form names twice",
      "named twice",
      today,
      form,
      (pages) =>
        block(pages[0]!, "form").presets!.push({
          fieldId: number,
          value: "x",
        }),
    ],
  ])("refuses %s and tells where", (_, message, page, where, change) => {
    const result = readApp(edit(change));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues).toContainEqual({
      ...at(page, where),
      path: expect.stringMatching(/^pages\.\d/),
      message: expect.stringContaining(message),
    });
  });

  it("keeps empty rows between blocks", () => {
    expect(firstOverlap([])).toBeNull();
    expect(readApp(edit(([page]) => (page.blocks[2]!.y = 900))).ok).toBe(true);
  });

  it("has room for 50 pages of 60 blocks and ends at its limits", () => {
    const full = (pages: number, blocks: number) => ({
      version: 1,
      pages: Array.from({ length: pages }, (_, index) => ({
        id: createBlockId(),
        name: `Seite ${index}`,
        kind: "list",
        tableId: WINES,
        blocks: Array.from({ length: blocks }, (_, index) => ({
          id: createBlockId(),
          type: "field",
          fieldId: name,
          x: (index % 3) * 4,
          y: Math.floor(index / 3) * 2,
          w: 4,
          h: 2,
        })),
      })),
    });
    expect(bytesOf(full(50, 60))).toBeLessThan(MAX_APP_BYTES);
    expect(readApp(full(MAX_PAGES, 60)).ok).toBe(true);
    expect(readApp(full(MAX_PAGES + 1, 0)).ok).toBe(false);
    expect(readApp(full(1, MAX_BLOCKS)).ok).toBe(true);
    expect(readApp(full(1, MAX_BLOCKS + 1)).ok).toBe(false);
    expect(readApp(full(MAX_PAGES, MAX_BLOCKS))).toMatchObject({
      issues: [{ pageId: null, message: expect.stringContaining("bytes") }],
    });
  });
});

describe("versions", () => {
  it("lead from step to step to the latest and leave the stored one alone", () => {
    const old = { version: 0, sides: sample.app.pages };
    const before = structuredClone(old);
    const { signIn } = stored;
    const steps: Steps = { 0: ({ sides }) => ({ pages: sides, signIn }) };
    expect(readApp(old, steps)).toEqual({ ok: true, app: stored });
    expect(old).toEqual(before);
    const seen: number[] = [];
    const step = (document: { version: number }) => {
      seen.push(document.version);
      return document;
    };
    expect(upgrade({ version: 1 }, { 1: step, 2: step }, 3).version).toBe(3);
    expect(seen).toEqual([1, 2]);
  });

  it("refuse a later one, one that nothing leads on from, and no document", () => {
    for (const input of [
      { ...stored, version: APP_FORMAT_VERSION + 1 },
      { ...stored, version: 0 },
      null,
      [],
      "app",
    ]) {
      expect(readApp(input).ok).toBe(false);
    }
  });
});

describe("gaps", () => {
  const missing = { reason: "missing" };
  const unfit = { reason: "unfit" };

  it("name a deleted field wherever it is used", () => {
    const shown = block(today, "view");
    expect(findGaps(stored, withField(WINES, stock))).toEqual([
      { ...at(today, shown), part: "filter", id: stock, ...missing },
      { ...at(today, shown), part: "editable", id: stock, ...missing },
      {
        ...at(wines, block(wines, "field", 2)),
        part: "field",
        id: stock,
        ...missing,
      },
    ]);
  });

  it("name a deleted table once for its page and each block", () => {
    expect(findGaps(stored, without("tables", WINES))).toEqual([
      {
        ...at(today, block(today, "view")),
        part: "table",
        id: WINES,
        ...missing,
      },
      { ...at(wines, null), part: "table", id: WINES, ...missing },
    ]);
  });

  it("name a view, a rule and a grant that are gone", () => {
    expect(findGaps(stored, without("views", late))).toEqual([
      { ...at(mine, mine.blocks[1]!), part: "view", id: late, ...missing },
    ]);
    const button = block(wines, "button");
    const about = { ...at(wines, button), part: "rule", id: button.ruleId };
    expect(findGaps(stored, without("rules", button.ruleId))).toEqual([
      { ...about, ...missing },
    ]);
    const rules = new Map(source.rules).set(button.ruleId, ORDERS);
    expect(findGaps(stored, { ...source, rules })).toEqual([
      { ...about, ...unfit },
    ]);
    expect(findGaps(stored, { ...source, grants: new Set() })).toEqual([
      { ...at(mine, null), part: "grant", id: grant, ...missing },
      { ...at(mine, mine.blocks[1]!), part: "grant", id: grant, ...missing },
    ]);
  });

  it("name the picture of the sign-in, which is on no page", () => {
    const signIn = {
      ...stored.signIn!,
      background: { kind: "file" as const, fileId: grant },
    };
    const app = { ...stored, signIn };
    const gap = {
      ...{ pageId: null, blockId: null, part: "picture", id: grant },
      ...missing,
    };
    expect(findGaps(app, source)).toEqual([gap]);
    expect(refusedGaps(app, stored, source)).toEqual([gap]);
    expect(refusedGaps(app, app, source)).toEqual([]);
    const pictures = new Map([[grant, 3]]);
    expect(findGaps(app, { ...source, pictures })).toEqual([]);
  });

  it("name a field that has another type by now", () => {
    expect(findGaps(stored, withField(ORDERS, customer, "text"))).toEqual([
      { ...at(mine, null), part: "own", id: customer, ...unfit },
      { ...at(mine, mine.blocks[1]!), part: "own", id: customer, ...unfit },
    ]);
    expect(
      findGaps(stored, withField(CUSTOMERS, account, "text")),
    ).toContainEqual({ ...at(mine, null), part: "own", id: account, ...unfit });
    const formula = findGaps(stored, withField(WINES, stock, "created_by"));
    expect(formula).toContainEqual({
      ...at(wines, block(wines, "field", 2)),
      part: "editable",
      id: stock,
      ...unfit,
    });
    const elsewhere = { ...source, links: new Map([[ordered, WINES]]) };
    expect(findGaps(stored, elsewhere)).toHaveLength(2);
  });

  it("name the entry of a button that has none of its rule", () => {
    const about = { ...at(today, press), part: "entry", id: press.entryId };
    expect(findGaps(stored, without("entries", press.entryId!))).toEqual([
      { ...about, ...missing },
    ]);
    const entries = new Map([[press.entryId!, ORDERS]]);
    expect(findGaps(stored, { ...source, entries })).toEqual([
      { ...about, ...unfit },
    ]);
    // One rule less says it all.
    expect(findGaps(stored, without("rules", press.ruleId))).toEqual([
      { ...at(today, press), part: "rule", id: press.ruleId, ...missing },
    ]);
  });

  it("let a stored button without an entry stay, and take no new one", () => {
    const none = edit(([page]) => delete block(page, "button").entryId);
    const gap = {
      ...at(today, press),
      ...{ part: "entry" as const, id: press.id, ...missing },
    };
    expect(readApp(none).ok).toBe(true);
    expect(findGaps(none, source)).toEqual([gap]);
    expect(refusedGaps(none, none, source)).toEqual([]);
    expect(refusedGaps(none, stored, source)).toEqual([gap]);
    expect(
      block(
        withoutGaps({ app: none, views }, [gap as AppGap]).app.pages[0]!,
        "button",
      ),
    ).toBeUndefined();
  });

  it("name what a form cannot ask for, and what its table demands", () => {
    const elsewhere = { ...source, links: new Map([[customer, CUSTOMERS]]) };
    for (const [found, reason] of [
      [findGaps(stored, elsewhere), unfit],
      [findGaps(stored, withField(ORDERS, ordered, "file")), unfit],
      [findGaps(stored, withField(ORDERS, ordered)), missing],
    ] as const) {
      expect(found).toEqual([
        { ...at(today, form), part: "field", id: ordered, ...reason },
      ]);
    }
    const demanding = (...ids: string[]) => {
      const table = { ...source.tables.get(ORDERS)!, demanded: new Set(ids) };
      const tables = new Map(source.tables).set(ORDERS, table);
      return { ...source, tables };
    };
    expect(findGaps(stored, demanding(number, day))).toEqual([]);
    const lacking = demanding(number, customer);
    const gap = {
      ...{ ...at(today, form), part: "required" as const, id: customer },
      reason: "missing" as const,
    };
    expect(findGaps(stored, lacking)).toEqual([gap]);
    // It may be stored like that, and it stays where it is.
    expect(refusedGaps(stored, { version: 1, pages: [] }, lacking)).toEqual([]);
    const shown = withoutGaps({ app: stored, views }, [gap]);
    expect(block(shown.app.pages[0]!, "form")).toEqual(form);
  });

  it("name an option that a view, a block or a preset asks for", () => {
    const before = source.tables.get(ORDERS)!;
    const tables = new Map(source.tables).set(ORDERS, {
      ...before,
      optionIds: new Map(),
      choosable: new Map(),
    });
    expect(findGaps(stored, { ...source, tables })).toEqual([
      { ...at(today, form), part: "preset", id: state, ...unfit },
      {
        ...at(mine, mine.blocks[1]!),
        part: "filter",
        id: state,
        ...missing,
        value: open,
      },
    ]);
    // Of the condition that the block has itself.
    expect(findGaps(stored, withField(ORDERS, bottles, "text"))).toEqual([
      {
        ...at(mine, mine.blocks[1]!),
        part: "filter",
        id: bottles,
        ...unfit,
      },
    ]);
  });

  it("name a field that a chart draws, because it would tell another number", () => {
    const drawing = (kind: "column" | "number", source: AppSource) => {
      const chart: AppView = {
        ...views[low]!,
        presentation: "chart",
        options: baseViewOptionsSchema.parse({
          group: { fieldId: wines.subtitleFieldId },
          chart: { kind, value: { summary: "sum", fieldId: stock } },
        }),
      };
      const shown = new Map(source.views).set(low, chart);
      return findGaps(stored, { ...source, views: shown })
        .filter(({ blockId }) => blockId === block(today, "view").id)
        .map(({ part, id, reason }) => [part, id, reason]);
    };
    expect(drawing("column", source)).toEqual([]);
    const text = withField(WINES, stock, "text");
    expect(drawing("column", text)).toContainEqual(["field", stock, "unfit"]);
    const group = wines.subtitleFieldId!;
    const gone = withField(WINES, group);
    expect(drawing("column", gone)).toEqual([["field", group, "missing"]]);
    // A single number has no groups.
    expect(drawing("number", gone)).toEqual([]);
  });

  it("name presets that are no fixed value of their field", () => {
    const preset = (fieldId: string, value: string | string[]) =>
      findGaps(
        edit(([page]) => {
          const copy = block(page, "form");
          copy.fields = [{ fieldId: number }];
          copy.presets = [{ fieldId, value }];
        }),
        withField(ORDERS, note, "person"),
      );
    expect(preset(bottles, "zwölf")).toHaveLength(1);
    // Neither an account nor an entry is ever part of the document.
    expect(preset(note, UNKNOWN)).toHaveLength(1);
    expect(preset(ordered, [UNKNOWN])).toHaveLength(1);
    expect(preset(state, open)).toEqual([]);
  });
});

describe("storing", () => {
  const lost = withField(WINES, stock);

  it("lets a gap stand that is there already, also when its block moves", () => {
    const moved = edit(([, page]) => (page.blocks[2]!.y = 30));
    expect(refusedGaps(moved, stored, lost)).toEqual([]);
    expect(refusedGaps(moved, EMPTY_APP, lost)).toHaveLength(3);
  });

  it("refuses every new one, also behind what is missing", () => {
    const twice = edit(([, page]) =>
      page.blocks.push({ ...page.blocks[2]!, id: createBlockId(), y: 30 }),
    );
    expect(refusedGaps(twice, stored, lost)).toMatchObject([
      { blockId: twice.pages[1]!.blocks[5]!.id, part: "field", id: stock },
    ]);
    const behind = edit(([, page]) => {
      block(page, "field").fieldId = UNKNOWN;
    });
    expect(refusedGaps(behind, stored, without("tables", WINES))).toMatchObject(
      [{ part: "field", id: UNKNOWN }],
    );
    const asked = edit(([, , page]) => {
      const view = block(page, "view");
      view.filter!.conditions.push({
        fieldId: UNKNOWN,
        comparison: "eq",
        values: [1],
      });
    });
    expect(refusedGaps(asked, stored, without("views", late))).toMatchObject([
      { part: "filter", id: UNKNOWN },
    ]);
  });
});

describe("the copies of views", () => {
  it("are those that the document names, with their fields told", () => {
    expect(copyViews(stored, source.views, source.tables)).toEqual({
      [low]: views[low],
      [late]: views[late],
    });
    const all = new Map(source.views).set(low, {
      ...views[low]!,
      options: { ...views[low]!.options, fields: null },
    });
    const copies = copyViews(stored, all, source.tables);
    expect(copies[low]!.options.fields).toEqual(
      source.tables.get(WINES)!.fields.map(({ id }) => id),
    );
    // A gallery takes the first files as its image and two short values beside the name.
    const cards = new Map(source.views).set(low, {
      ...all.get(low)!,
      presentation: "gallery",
    });
    expect(copyViews(stored, cards, source.tables)[low]!.options).toMatchObject(
      {
        imageField: block(wines, "field").fieldId,
        fields: [name, wines.subtitleFieldId, stock],
      },
    );
    // The columns of a board can be those of the first field.
    const board = new Map(cards).set(low, {
      ...cards.get(low)!,
      presentation: "board",
    });
    const named = withField(WINES, name, "single_select");
    expect(copyViews(stored, board, named.tables)[low]!.options.group).toEqual({
      fieldId: name,
    });
    // A chart keeps the field that it takes without a choice.
    const chart = new Map(board).set(low, {
      ...board.get(low)!,
      presentation: "chart",
    });
    expect(copyViews(stored, chart, named.tables)[low]!.options).toMatchObject({
      group: { fieldId: name },
      chart: { kind: "column", value: { summary: "count" } },
      fields: source.tables.get(WINES)!.fields.map(({ id }) => id),
    });
    const left = without("views", late);
    expect(Object.keys(copyViews(stored, left.views, left.tables))).toEqual([
      low,
    ]);
  });
});

describe("what others see", () => {
  const all = { app: stored, views };

  it("has no trace of what is held back from them", () => {
    const shown = showApp(all);
    expect(shown.app.pages.map(({ id }) => id)).toEqual([today.id, wines.id]);
    expect(Object.keys(shown.views)).toEqual([low]);
    const text = JSON.stringify(shown);
    for (const hidden of [
      "visibleTo",
      "presets",
      "comparison",
      "Aus der App",
      "signIn",
      grant,
      late,
      open,
      mine.id,
      state,
      press.entryId!,
    ]) {
      expect(text).not.toContain(hidden);
    }
    // It is still a document of the format, and the stored one is as before.
    expect(read(shown.app)).toEqual(shown.app);
    expect(stored).toEqual(sample.app);
  });

  it("is held back also with an empty list, from all but those who see everything", () => {
    const limited = edit(([page]) => (page.blocks[0]!.visibleTo = []));
    const some = showApp({ app: limited, views });
    expect(some.app.pages[0]!.blocks).toHaveLength(3);
    const every = showApp({ app: limited, views }, () => true);
    expect(every.app.pages).toHaveLength(3);
    expect(every.app.pages[0]!.blocks).toHaveLength(4);
    expect(JSON.stringify(every)).not.toMatch(/visibleTo|presets|comparison/);
  });

  const visible = (gaps: AppGap[]) => withoutGaps(all, gaps);
  it("leaves the place of a block empty that leads nowhere", () => {
    const left = visible(findGaps(stored, without("views", low)));
    expect(left.app.pages[0]!.blocks).toEqual([
      today.blocks[0],
      ...today.blocks.slice(2),
    ]);
    expect(Object.keys(left.views)).toEqual([late]);
  });

  it("loses a page without its table or the way to the own entries", () => {
    const pages = (now: AppSource) =>
      visible(findGaps(stored, now)).app.pages.map(({ id }) => id);
    expect(pages(without("tables", WINES))).toEqual([today.id, mine.id]);
    expect(pages(withField(CUSTOMERS, account))).toEqual([today.id, wines.id]);
  });

  it("loses only what is missing where the rest is of use", () => {
    const line = visible(findGaps(stored, withField(ORDERS, bottles)));
    expect(block(line.app.pages[0]!, "form").fields).toEqual(
      form.fields.slice(0, 2),
    );
    const subtitle = visible(
      findGaps(stored, withField(WINES, wines.subtitleFieldId!)),
    ).app.pages[1]!;
    expect(subtitle).not.toHaveProperty("subtitleFieldId");
    expect(subtitle.blocks).toEqual(wines.blocks);
    const kept = showApp(all);
    const readOnly = withoutGaps(
      kept,
      findGaps(kept.app, {
        ...withField(WINES, stock, "created_by"),
        views: new Map(Object.entries(kept.views)),
      }),
    );
    expect(block(readOnly.app.pages[0]!, "view").editable).toEqual([]);
    expect(block(readOnly.app.pages[1]!, "field", 2).editable).toBe(false);
  });
});
