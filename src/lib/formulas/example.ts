import type { FormulaContext } from "./evaluate";
import { FormulaSchema, type FormulaField } from "./schema";
import type { FormulaInput } from "./values";

/** The table and the entry that the examples of the functions are about. */

const field = (
  tableId: string,
  number: number,
  name: string,
  type: FormulaField["type"],
  rest: Partial<FormulaField> = {},
): FormulaField => ({
  id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
  tableId,
  name,
  type,
  format: type === "number" ? { kind: "plain" } : null,
  link: null,
  lookup: null,
  ...rest,
});
const EURO = { format: { kind: "currency", currency: "EUR" } } as const;
const linkTo = (tableId: string, multiple: boolean) => ({
  link: {
    kind: "entry",
    multiple,
    target: { baseId: "example", tableId, fieldId: null },
  } as const,
});

const TABLE = "articles";
const FIELDS: [field: FormulaField, values: Record<string, FormulaInput>][] = [
  [field(TABLE, 1, "Name", "text"), { article: "Schraube M8" }],
  [field(TABLE, 2, "Preis", "number", EURO), { article: 12.5 }],
  [field(TABLE, 3, "Bestand", "number"), { article: 8 }],
  [
    field(TABLE, 4, "Rabatt", "number", { format: { kind: "percent" } }),
    { article: 0.15 },
  ],
  [field(TABLE, 5, "Lieferdatum", "date"), { article: "2027-01-31" }],
  [
    field(TABLE, 6, "Angelegt am", "created_at"),
    { article: "2026-11-02T08:15:00.000Z" },
  ],
  [field(TABLE, 7, "Aktiv", "checkbox"), { article: true }],
  [
    field(TABLE, 8, "Schlagworte", "multi_select"),
    { article: ["Metall", "Lager"] },
  ],
  [field(TABLE, 9, "Notiz", "long_text"), {}],
  [
    field(TABLE, 10, "Lieferant", "link", linkTo("suppliers", false)),
    { article: [{ id: "supplier", name: "Eisen Krüger" }] },
  ],
  [
    field(TABLE, 11, "Bestellungen", "link", linkTo("orders", true)),
    {
      article: [
        { id: "order-1", name: "B-1" },
        { id: "order-2", name: "B-2" },
      ],
    },
  ],
  [field("suppliers", 20, "Name", "text"), { supplier: "Eisen Krüger" }],
  [field("suppliers", 21, "Region", "single_select"), { supplier: "Nord" }],
  [
    field("suppliers", 22, "E-Mail", "email"),
    { supplier: "bestellung@example.com" },
  ],
  [
    field("orders", 30, "Nummer", "text"),
    { "order-1": "B-1", "order-2": "B-2" },
  ],
  [
    field("orders", 31, "Betrag", "number", EURO),
    { "order-1": 100, "order-2": 50 },
  ],
  [
    field("orders", 32, "Datum", "date"),
    { "order-1": "2026-10-05", "order-2": "2026-12-01" },
  ],
];

const values = new Map(
  FIELDS.map(([{ id }, read]) => [id, new Map(Object.entries(read))]),
);

export const EXAMPLE_FIELDS = FIELDS.map(([example]) => example);
export const EXAMPLE_TABLE = {
  schema: new FormulaSchema(EXAMPLE_FIELDS),
  tableId: TABLE,
};
export const EXAMPLE_CONTEXT: FormulaContext = {
  entryId: "article",
  read: (entryId, fieldId) => values.get(fieldId)?.get(entryId) ?? null,
  now: new Date("2026-12-24T09:30:00Z"),
  timeZone: "Europe/Berlin",
};
