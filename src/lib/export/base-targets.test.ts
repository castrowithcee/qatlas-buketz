import { describe, expect, it } from "vitest";
import {
  conditionKind,
  conditionTargets,
  hideInConditions,
  hideInText,
  textTargets,
} from "./base-targets";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const instance = new URL("https://qatlas-one.test");
const [WS, KNOWN, SECRET, PROJECT] = [id(1), id(2), id(3), id(4)];

describe("a text", () => {
  const task = (target: string) =>
    `https://qatlas-one.test/workspaces/${WS}/projekte/${PROJECT}/aufgaben/${target}`;

  it("names its references, mentions and own addresses", () => {
    const text = [
      `:ref[Seite]{page="${KNOWN}"} und :mention[Ada]{account="${id(9)}"}`,
      `[Aufgabe](${task(SECRET)}), /workspaces/${WS}/bases/${id(5)}/tabellen/${id(6)}`,
      `![Bild](/api/v1/files/${id(7)}/content)`,
      `https://fremd.test/workspaces/${WS}/bases/${id(8)}`,
      `/workspaces/${WS}/einstellungen`,
    ].join("\n");
    expect(textTargets(text, instance)).toEqual([
      { kind: "page", id: KNOWN },
      { kind: "account", id: id(9) },
      { kind: "task", id: SECRET },
      { kind: "base", id: id(5) },
      { kind: "file", id: id(7) },
    ]);
  });

  it("loses ids and words of what is not seen, and nothing else", () => {
    const seen = new Set([`page ${KNOWN}`]);
    const hide = (text: string) => hideInText(text, instance, seen);
    const kept = `# =Plan\n:ref[Seite]{page="${KNOWN}"} https://fremd.test/workspaces/${WS}/x ${SECRET}`;
    expect(hide(kept)).toBe(kept);
    expect(hide(`a :ref[Geheim]{task="${SECRET}"} b`)).toBe(
      'a :ref[hidden]{task="hidden"} b',
    );
    expect(hide(`:mention[Max]{account="${SECRET}"}`)).toBe(
      ':mention[hidden]{account="hidden"}',
    );
    expect(hide(`- [Geheim](${task(SECRET)}): ${task(SECRET)}.`)).toBe(
      "- hidden: hidden",
    );
  });
});

describe("the conditions of a view or an app", () => {
  const field = (more: object) =>
    ({
      type: "text",
      link: null,
      lookup: null,
      formula: null,
      ...more,
    }) as Parameters<typeof conditionKind>[0];

  it("are about ids of links or about something concealed", () => {
    expect(conditionKind(field({}))).toBeNull();
    expect(conditionKind(field({ type: "link", link: { kind: "task" } }))).toBe(
      "task",
    );
    expect(
      conditionKind(field({ type: "lookup", lookup: { aggregation: null } })),
    ).toBe("concealed");
    expect(
      conditionKind(field({ type: "lookup", lookup: { aggregation: "sum" } })),
    ).toBeNull();
    expect(
      conditionKind(field({ type: "formula", formula: { result: null } })),
    ).toBe("concealed");
  });

  it("only hold what is seen, wherever they stand", () => {
    const [text, link, concealed] = [id(10), id(11), id(12)];
    const kinds = new Map([
      [link, "entry"],
      [concealed, "concealed"],
    ] as const);
    const make = (seen: unknown, gone: unknown, other: unknown) => ({
      pages: [
        {
          blocks: [
            {
              filter: {
                match: "any",
                conditions: [
                  {
                    fieldId: link,
                    comparison: "eq",
                    values: [seen, gone, null],
                  },
                  {
                    match: "all",
                    conditions: [
                      { fieldId: concealed, comparison: "eq", values: [other] },
                      { fieldId: text, comparison: "eq", values: [SECRET] },
                    ],
                  },
                ],
              },
              presets: [{ fieldId: link, value: SECRET }],
            },
          ],
        },
      ],
    });
    const value = make(KNOWN, SECRET, "Geheimer Text");
    expect(conditionTargets(value, kinds)).toEqual([
      { kind: "entry", id: KNOWN },
      { kind: "entry", id: SECRET },
    ]);
    hideInConditions(value, kinds, new Set([`entry ${KNOWN}`]));
    expect(value).toEqual(make(KNOWN, "hidden", "hidden"));
  });
});
