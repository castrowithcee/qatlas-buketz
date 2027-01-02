import { describe, expect, it } from "vitest";
import { LOCALES } from "@/i18n/locales";
import { arrange, COLUMN, ROW } from "./arrange";
import { WORKFLOW_DIRECTORY } from "./areas";
import {
  checkWorkflow,
  FINDING_CODES,
  MAX_FINDINGS,
  TIME_UNITS,
} from "./check";
import { CONTROL_WORKFLOW } from "./control";
import { dataInText, readDataPath, readValue } from "./data";
import { createDirectory, EVERYWHERE, ONE_WAY } from "./directory";
import { checkForPublishing } from "./publishing";
import {
  EMPTY_WORKFLOW,
  MAX_STEPS,
  MAX_WORKFLOW_BYTES,
  readWorkflow,
  type Workflow,
} from "./schema";
import {
  describeDirectory,
  describeFindings,
  loadWorkflowTexts,
  type WorkflowTexts,
} from "./texts";

const uuid = (n: number) =>
  `0b6f5c1e-1111-4222-8333-${String(n).padStart(12, "0")}`;
const TABLE = uuid(1);
const STOCK = uuid(2);
const KIND = uuid(3);
const PROJECT = uuid(4);
const PERSON = uuid(5);

type Settings = Record<string, unknown>;
/** Steps as [id, type, settings], connections as "from.outlet > to". */
function workflow(
  steps: [string, string, Settings?][],
  ...connections: string[]
): Workflow {
  const read = readWorkflow({
    version: 1,
    steps: steps.map(([id, type, settings]) => ({ id, type, settings })),
    connections: connections.map((line) => {
      const [from = "", to] = line.split(" > ");
      const [step, outlet] = from.split(".");
      return { from: step, ...(outlet && { outlet }), to };
    }),
  });
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.workflow;
}

const TRIGGER: [string, string, Settings] = [
  "start",
  "entry.field_changed",
  { tableId: TABLE, fieldId: STOCK },
];
const IF: [string, string, Settings] = [
  "low",
  "flow.if",
  {
    match: "all",
    conditions: [
      { data: `start.entry.values.${STOCK}`, comparison: "lt", values: [12] },
      { data: `start.entry.values.${KIND}`, comparison: "ne", values: [KIND] },
    ],
  },
];
const TASK: [string, string, Settings] = [
  "order",
  "task.create",
  { projectId: PROJECT, title: "{{start.entry.name}} nachbestellen" },
];
const TELL: [string, string, Settings] = [
  "tell",
  "notification.send",
  { to: PERSON, about: "order.task" },
];
const MARK: [string, string, Settings] = [
  "mark",
  "entry.set_field",
  { entry: "start.entry", fieldId: KIND, value: KIND },
];
const REORDER = workflow(
  [TRIGGER, IF, TASK, TELL, MARK],
  "start > low",
  "low.met > order",
  "order > tell",
  "low.otherwise > mark",
);

const check = (it: Workflow, place: "base" | "project" = "base") =>
  checkWorkflow(it, place, WORKFLOW_DIRECTORY).map(
    ({ code, stepId, setting, value }) =>
      [code, stepId, setting, value].filter((part) => part !== null).join(" "),
  );

describe("the format", () => {
  it("fills in what may be left out and keeps the rest", () => {
    expect(REORDER.connections[0]).toEqual({
      from: "start",
      outlet: "next",
      to: "low",
    });
    expect(readWorkflow(REORDER)).toEqual({ ok: true, workflow: REORDER });
    expect(readWorkflow(EMPTY_WORKFLOW).ok).toBe(true);
    expect(workflow([["a", "flow.if"]]).steps[0]!.settings).toEqual({});
  });

  const step = { id: "a", type: "flow.if" };
  const deep = JSON.parse(`${"[".repeat(50_000)}${"]".repeat(50_000)}`);
  it.each<[string, object, string]>([
    ["another version", { version: 2 }, "version"],
    ["an unknown part", { name: "x" }, ""],
    ["a part of a step", { steps: [{ ...step, x: 1 }] }, "steps.0"],
    ["an id with a dot", { steps: [{ ...step, id: "a.b" }] }, "steps.0.id"],
    ["an id used twice", { steps: [step, step] }, "steps.1.id"],
    ["a type", { steps: [{ ...step, type: "if" }] }, "steps.0.type"],
    [
      "a position between pixels",
      { steps: [{ ...step, position: { x: 0.5, y: 0 } }] },
      "steps.0.position.x",
    ],
    [
      "a character that cannot be stored",
      { steps: [{ ...step, settings: { data: "\0" } }] },
      "steps.0.settings",
    ],
    [
      "endless depth",
      { steps: [{ ...step, settings: { data: deep } }] },
      "steps.0.settings",
    ],
    [
      "a way to nowhere",
      { steps: [step], connections: [{ from: "a", to: "b" }] },
      "connections.0.to",
    ],
    [
      "two ways from one outlet",
      {
        steps: [step, { ...step, id: "b" }],
        connections: [
          { from: "a", to: "b" },
          { from: "a", to: "a" },
        ],
      },
      "connections.1.outlet",
    ],
    [
      "too many steps",
      {
        steps: Array.from({ length: MAX_STEPS + 1 }, (_, n) => ({
          ...step,
          id: `s${n}`,
        })),
      },
      "steps",
    ],
    [
      "too much of it",
      {
        steps: [
          { ...step, settings: { data: "x".repeat(MAX_WORKFLOW_BYTES) } },
        ],
      },
      "",
    ],
  ])("refuses %s", (_, part, path) => {
    const read = readWorkflow({ ...EMPTY_WORKFLOW, ...part });
    expect(read.ok ? [] : read.issues.map((issue) => issue.path)).toEqual([
      path,
    ]);
  });

  it("tells at which step", () => {
    for (const input of [null, 1, [], { steps: 1 }, { steps: [null] }]) {
      expect(readWorkflow(input).ok).toBe(false);
    }
    expect(
      readWorkflow({ ...EMPTY_WORKFLOW, steps: [{ id: "a", type: "" }] }),
    ).toMatchObject({ issues: [{ stepId: "a" }] });
  });
});

describe("data of earlier steps", () => {
  it("is named by step, data and field", () => {
    expect(readDataPath("a.task")).toEqual({
      stepId: "a",
      name: "task",
      field: null,
    });
    expect(readDataPath("a.task.customFields.x")?.field).toBe("customFields.x");
    for (const raw of ["", "a", "a.", ".a", "A.b", null, 1, ["a.b"]]) {
      expect(readDataPath(raw), String(raw)).toBeNull();
    }
  });

  it("stands in texts between two braces", () => {
    expect(dataInText("{{a.b}} and {{ c.d }}, {{{e.f}}}, {g} {{h {{i")).toEqual(
      ["a.b", "c.d", "e.f"],
    );
    expect(dataInText(`${"{{ ".repeat(50_000)}`)).toEqual([]);
  });

  it("is told apart from values that only look like it", () => {
    expect(readValue("{{a.b}}")).toEqual({ literal: "{{a.b}}" });
    expect(readValue({ text: "{{a.b}}" })).toEqual({ text: "{{a.b}}" });
    expect(readValue({ data: "a.b" })).toEqual({ data: "a.b" });
    expect(readValue(null)).toEqual({ literal: null });
    for (const raw of [undefined, {}, { data: 1 }, { data: "a", text: "b" }]) {
      expect(readValue(raw)).toBeNull();
    }
  });
});

describe("the check", () => {
  it("finds nothing in a complete workflow", () => {
    expect(check(REORDER)).toEqual([]);
  });

  it("wants one trigger at the beginning and something after it", () => {
    expect(check(EMPTY_WORKFLOW)).toEqual(["no_trigger"]);
    expect(check(workflow([TASK, TELL], "order > tell"))).toEqual([
      "no_trigger",
      "unknown_data order title start.entry.name",
    ]);
    expect(check(workflow([TRIGGER]))).toEqual(["no_action start"]);
    expect(
      check(workflow([TRIGGER, ["two", "entry.created"]], "start > two")),
    ).toEqual([
      "no_action start",
      "several_triggers two",
      "trigger_not_first two",
      "missing_setting two tableId",
    ]);
  });

  it("finds circles and what nothing leads to", () => {
    expect(
      check(
        workflow(
          [TRIGGER, MARK, ["a", "flow.wait", { time: {} }], TASK],
          "start > mark",
          "mark > a",
          "a > mark",
        ),
      ),
    ).toEqual([
      "circle mark",
      "circle a",
      "invalid_setting a time",
      "unreachable order",
    ]);
  });

  it("knows the outlets of a step, also those of its cases", () => {
    const ways: [string, string, Settings] = [
      "ways",
      "flow.switch",
      {
        data: `start.entry.values.${KIND}`,
        cases: [{ outlet: "red", values: ["r"] }],
      },
    ];
    expect(
      check(
        workflow(
          [TRIGGER, ways, MARK, TASK],
          "start > ways",
          "ways.red > mark",
          "ways.otherwise > order",
          "order.red > mark",
        ),
      ),
    ).toEqual(["unknown_outlet order red"]);
    const twice = structuredClone(ways);
    twice[2].cases = [
      { outlet: "red", values: ["r"] },
      { outlet: "otherwise", values: ["g"] },
    ];
    expect(check(workflow([TRIGGER, twice], "start > ways"))).toEqual([
      "invalid_setting ways cases",
    ]);
  });

  it("knows steps, settings and places", () => {
    expect(
      check(workflow([TRIGGER, ["a", "task.fly", { x: 1 }]], "start > a")),
    ).toEqual(["unknown_step a task.fly"]);
    expect(check(workflow([TRIGGER, MARK], "start > mark"), "project")).toEqual(
      ["wrong_place start"],
    );
    expect(
      check(
        workflow(
          [
            TRIGGER,
            ["a", "task.create", { projectId: "x", title: " ", colour: 1 }],
            ["b", "flow.if", { match: "some", conditions: [] }],
            ["c", "entry.set_field", { entry: 1, fieldId: "name", value: {} }],
          ],
          "start > a",
          "a > b",
          "b.met > c",
        ),
      ),
    ).toEqual([
      "invalid_setting a projectId",
      "missing_setting a title",
      "unknown_setting a colour",
      "invalid_setting b match",
      "missing_setting b conditions",
      "invalid_setting c entry",
      "invalid_setting c fieldId",
      "invalid_setting c value",
    ]);
  });

  it("takes null for a value and only for one", () => {
    const empty = structuredClone(MARK);
    empty[2].value = null;
    expect(check(workflow([TRIGGER, empty], "start > mark"))).toEqual([]);
    empty[2].fieldId = null;
    expect(check(workflow([TRIGGER, empty], "start > mark"))).toEqual([
      "missing_setting mark fieldId",
    ]);
  });

  it("knows only data of steps that come before on every way", () => {
    const steps = (about: string): [string, string, Settings?][] => [
      TRIGGER,
      IF,
      TASK,
      MARK,
      ["tell", "notification.send", { to: PERSON, about }],
    ];
    const joined = (about: string) =>
      check(
        workflow(
          steps(about),
          "start > low",
          "low.met > order",
          "low.otherwise > mark",
          "order > tell",
          "mark > tell",
        ),
      );
    expect(joined("start.entry")).toEqual([]);
    expect(joined("order.task")).toEqual([
      "unavailable_data tell about order.task",
    ]);
    expect(joined("gone.task")).toEqual(["unknown_data tell about gone.task"]);
    expect(joined("start.task")).toEqual([
      "unknown_data tell about start.task",
    ]);
    expect(joined("start.entry.colour")).toEqual([
      "unknown_data tell about start.entry.colour",
    ]);
    expect(joined("start.entry.name")).toEqual([
      "unfit_data tell about start.entry.name",
    ]);
    expect(joined("tell.task")).toEqual(["unknown_data tell about tell.task"]);
  });

  it("looks at data in texts, values and conditions", () => {
    const text = (title: string) => [
      TRIGGER,
      ["order", "task.create", { projectId: PROJECT, title }] as typeof TASK,
    ];
    expect(
      check(
        workflow(
          text("{{start.entry}} {{start.day}} {{x}} {{x}}"),
          "start > order",
        ),
      ),
    ).toEqual([
      "unfit_data order title start.entry",
      "unknown_data order title x",
    ]);
    const value = (raw: unknown) =>
      check(
        workflow(
          [TRIGGER, [MARK[0], MARK[1], { ...MARK[2], value: raw }]],
          "start > mark",
        ),
      );
    expect(value({ data: "start.day" })).toEqual([]);
    expect(value({ text: "{{start.nothing}}" })).toEqual([
      "unknown_data mark value start.nothing",
    ]);
    expect(value("{{start.nothing}}")).toEqual([]);
    const condition = (rest: object) =>
      check(
        workflow(
          [
            TRIGGER,
            [
              "low",
              "flow.if",
              {
                match: "any",
                conditions: [{ data: "start.entry.name", ...rest }],
              },
            ],
          ],
          "start > low",
        ),
      );
    expect(condition({ comparison: "eq", values: [null, "a"] })).toEqual([]);
    expect(
      condition({ comparison: "eq", values: [{ data: "start.x" }] }),
    ).toEqual(["unknown_data low conditions start.x"]);
    for (const wrong of [
      { comparison: "like", values: ["a"] },
      { comparison: "lt", values: [1, 2] },
      { comparison: "contains", values: [null] },
      { comparison: "eq", values: [] },
    ]) {
      expect(condition(wrong)).toEqual(["invalid_setting low conditions"]);
    }
  });

  it("waits for a duration or a date", () => {
    const wait = (time: unknown) =>
      check(workflow([TRIGGER, ["a", "flow.wait", { time }]], "start > a"));
    for (const unit of TIME_UNITS) {
      expect(wait({ amount: 3, unit })).toEqual([]);
    }
    expect(wait({ data: "start.day" })).toEqual([]);
    expect(wait({ data: "start.entry.name" })).toEqual([
      "unfit_data a time start.entry.name",
    ]);
    for (const time of [3, "3 days", { amount: 0, unit: "days" }]) {
      expect(wait(time)).toEqual(["invalid_setting a time"]);
    }
  });

  it("stops before it tells more than anybody reads", () => {
    const steps = Array.from(
      { length: MAX_STEPS },
      (_, n): [string, string] => [`s${n}`, "flow.if"],
    );
    expect(check(workflow(steps))).toHaveLength(MAX_FINDINGS);
  });
});

describe("a further area", () => {
  const SEARCH = {
    area: "stock",
    objects: [{ type: "bottle", fields: [{ name: "year", type: "number" }] }],
    steps: [
      {
        type: "stock.search",
        kind: "action",
        places: EVERYWHERE,
        settings: [],
        outlets: ONE_WAY,
        data: [
          { name: "bottles", type: "bottle", list: true },
          { name: "count", type: "number" },
        ],
      },
    ],
  } as const;
  const directory = createDirectory([...WORKFLOW_DIRECTORY.areas, SEARCH]);
  const each = (list: string, outlet: string, title: string) =>
    checkWorkflow(
      workflow(
        [
          TRIGGER,
          ["found", "stock.search"],
          ["loop", "flow.each", { list }],
          ["order", "task.create", { projectId: PROJECT, title }],
        ],
        "start > found",
        "found > loop",
        `loop.${outlet} > order`,
      ),
      "base",
      directory,
    ).map(({ code, stepId }) => `${code} ${stepId}`);

  it("needs no change of the check", () => {
    const all = "{{loop.item.year}} {{found.count}}";
    expect(each("found.bottles", "each", all)).toEqual([]);
    // After the repetition there is no current one.
    expect(each("found.bottles", "done", all)).toEqual([
      "unavailable_data order",
    ]);
    expect(each("found.bottles", "done", "{{found.count}}")).toEqual([]);
    expect(each("found.bottles", "each", "{{loop.item.colour}}")).toEqual([
      "unknown_data order",
    ]);
    expect(each("found.bottles", "each", "{{loop.item}}")).toEqual([
      "unfit_data order",
    ]);
    expect(each("found.count", "each", "x")).toEqual(["unfit_data loop"]);
    expect(each("start.entry", "each", "x")).toEqual(["unfit_data loop"]);
  });

  it("looks up lists that lead to each other only once", () => {
    const circle = workflow(
      [
        ["a", "flow.each", { list: "b.item" }],
        ["b", "flow.each", { list: "a.item" }],
        ["c", "task.create", { title: "{{a.item.name}}" }],
      ],
      "a.each > b",
      "b.each > c",
    );
    expect(() => checkWorkflow(circle, "base", directory)).not.toThrow();
  });

  it("may not take a type that there is already", () => {
    expect(() => createDirectory([SEARCH, SEARCH])).toThrow();
  });
});

describe("publishing", () => {
  const publish = (it: Workflow) =>
    checkForPublishing(it, "base").map(({ code, stepId }) => [code, stepId]);

  it("takes what a rule can do", () => {
    expect(publish(workflow([TRIGGER, MARK], "start > mark"))).toEqual([]);
  });

  it("refuses what nothing carries out yet, at each step", () => {
    for (const { type } of CONTROL_WORKFLOW.steps) {
      const found = publish(workflow([TRIGGER, ["a", type]], "start > a"));
      expect(found.map(([, step]) => step)).toContain("a");
    }
    expect(publish(REORDER)).toEqual(
      ["low", "order", "tell", "mark"].map((id) => ["not_runnable", id]),
    );
    expect(
      publish(workflow([TRIGGER, TASK, TELL], "start > order", "order > tell")),
    ).toEqual([["not_runnable", "tell"]]);
  });
});

describe("the arrangement", () => {
  const at = (it: Workflow) =>
    Object.fromEntries(
      arrange(it).steps.map(({ id, position }) => [
        id,
        [position!.x / COLUMN, position!.y / ROW],
      ]),
    );

  it("goes to the right, with a row for each way", () => {
    expect(at(REORDER)).toEqual({
      start: [0, 0],
      low: [1, 0],
      order: [2, 0],
      tell: [3, 0],
      mark: [2, 1],
    });
  });

  it("keeps the positions that there are and covers none", () => {
    const moved = structuredClone(REORDER);
    moved.steps[0]!.position = { x: COLUMN, y: ROW };
    moved.steps[3]!.position = { x: 3 * COLUMN, y: 1.5 * ROW };
    expect(at(moved)).toEqual({
      start: [1, 1],
      low: [2, 1],
      order: [3, 3],
      tell: [3, 1.5],
      mark: [3, 4],
    });
    const arranged = arrange(moved);
    expect(arrange(arranged)).toBe(arranged);
    expect(readWorkflow(arranged).ok).toBe(true);
  });

  it("puts a step right of everything that leads to it, and ends in a circle too", () => {
    expect(
      at(
        workflow(
          [TELL, TRIGGER, TASK, ["a", "flow.wait"], ["b", "flow.wait"]],
          "start > order",
          "order > tell",
          "a > b",
          "b > a",
        ),
      ),
    ).toMatchObject({ tell: [2, 0], order: [1, 0], a: [0, 1] });
  });
});

describe("the texts", () => {
  it.each(LOCALES.map(({ code }) => code))(
    "of %s name everything in the directory",
    async (locale) => {
      const texts = await loadWorkflowTexts(locale);
      const missing: string[] = [];
      const t: WorkflowTexts = Object.assign(
        (key: string, values?: Record<string, string>) => {
          if (!texts.has(key)) missing.push(key);
          return texts(key, values);
        },
        { has: texts.has },
      );
      const described = describeDirectory(WORKFLOW_DIRECTORY, t);
      for (const unit of TIME_UNITS) t(`choices.unit.${unit}`);
      for (const code of FINDING_CODES) {
        t(`findings.${code}`, { setting: "", value: "", outlets: "" });
      }
      expect(missing).toEqual([]);
      // Plain data, as the API answers with it.
      expect(JSON.parse(JSON.stringify(described))).toEqual(described);
      expect(
        described.kinds.find(({ kind }) => kind === "text")?.help,
      ).toContain("{{trigger.task.title}}");
    },
  );

  it("say what is wrong at which setting", async () => {
    const it = workflow([TRIGGER, ["a", "task.create"]], "start.red > a");
    const messages = async (locale: "de" | "en") =>
      describeFindings(
        checkWorkflow(it, "base", WORKFLOW_DIRECTORY),
        it,
        WORKFLOW_DIRECTORY,
        await loadWorkflowTexts(locale),
      ).map(({ message }) => message);
    expect(await messages("en")).toEqual([
      "This step has no outlet “red”. There are: next.",
      "“Project” is missing.",
      "“Title” is missing.",
    ]);
    expect((await messages("de"))[1]).toBe("„Projekt“ fehlt.");
  });
});
