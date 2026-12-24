import { z } from "zod";
import { baseFilterSchema } from "@/lib/bases/view-options";
import { isBlockId } from "@/lib/pages/format/ids";
import { COLUMNS, firstOverlap, MAX_BLOCK_ROWS, MAX_ROWS } from "./grid";

/**
 * How an app is stored: its pages and the blocks on them. Tables, fields, views and rules are named by id, and no
 * value of an entry is in here. What the app is called and who may use it is stored apart from it.
 *
 * A new optional part keeps the version. A part that means something else needs the next one, with a step in read.ts.
 */

export const APP_FORMAT_VERSION = 1;
export const MAX_PAGES = 50;
export const MAX_BLOCKS = 200;
/** Of the whole document as JSON, in UTF-8. */
export const MAX_APP_BYTES = 500_000;
export const MAX_APP_TEXT = 5_000;
export const MAX_FORM_FIELDS = 100;
export const MAX_GRANTS = 100;
const MAX_EDITABLE_FIELDS = 500;

const id = z
  .string()
  .refine(isBlockId, { message: "Not an id of 12 characters." });
const target = z.uuid().toLowerCase();
const text = (max: number) =>
  z
    .string()
    .max(max)
    // PostgreSQL stores neither of them.
    .refine((value) => !value.includes("\0") && value.isWellFormed(), {
      message: "Holds characters that cannot be stored.",
    });
const label = text(200).refine((value) => value.trim() !== "", {
  message: "Is empty.",
});
const unique = (max: number) =>
  z
    .array(target)
    .max(max)
    .refine((all) => new Set(all).size === all.length, {
      message: "Named twice.",
    });

/** From an entry to the person it belongs to: a person field, or a link within the base and a person field behind it. */
const own = z.array(target).min(1).max(2);
/** Grants of the app, never accounts. With none that is left only those who manage the base see it. */
const visibleTo = unique(MAX_GRANTS);

const frame = {
  id,
  x: z.int().min(0),
  y: z.int().min(0),
  w: z.int().min(1).max(COLUMNS),
  h: z.int().min(1).max(MAX_BLOCK_ROWS),
  background: z.boolean().optional(),
  visibleTo: visibleTo.optional(),
};

const formSchema = z
  .strictObject({
    ...frame,
    type: z.literal("form"),
    tableId: target,
    title: label.optional(),
    fields: z
      .array(
        z.strictObject({
          fieldId: target,
          /** Instead of the name of the field. */
          label: label.optional(),
          required: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(MAX_FORM_FIELDS),
    /** Written with every entry, and nobody who fills in the form learns of them. */
    presets: z
      .array(
        z.union([
          z.strictObject({
            fieldId: target,
            value: z.union([
              text(MAX_APP_TEXT),
              z.number(),
              z.boolean(),
              z.array(target).max(MAX_FORM_FIELDS),
            ]),
          }),
          z.strictObject({ fieldId: target, computed: z.literal("today") }),
        ]),
      )
      .max(MAX_FORM_FIELDS)
      .optional(),
    thanks: text(MAX_APP_TEXT).optional(),
  })
  .refine(
    ({ fields, presets = [] }) => {
      const ids = [...fields, ...presets].map(({ fieldId }) => fieldId);
      return new Set(ids).size === ids.length;
    },
    { path: ["fields"], message: "A field is named twice." },
  );

const blockSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...frame,
    type: z.literal("text"),
    text: text(MAX_APP_TEXT),
    heading: z.boolean().optional(),
  }),
  z.strictObject({
    ...frame,
    type: z.literal("field"),
    fieldId: target,
    large: z.boolean().optional(),
    editable: z.boolean().optional(),
  }),
  z.strictObject({ ...frame, type: z.literal("linked"), fieldId: target }),
  z.strictObject({
    ...frame,
    type: z.literal("view"),
    viewId: target,
    /** Holds back more than the view does, never less. */
    filter: baseFilterSchema.optional(),
    own: own.optional(),
    /** The fields that can be changed in it. */
    editable: unique(MAX_EDITABLE_FIELDS).optional(),
  }),
  formSchema,
  z.strictObject({
    ...frame,
    type: z.literal("button"),
    ruleId: target,
    label,
  }),
]);
export type AppBlock = z.output<typeof blockSchema>;

const page = {
  id,
  name: label,
  /** A name of the library of symbols, which may lose it again. */
  symbol: z
    .string()
    .regex(/^[a-z0-9-]{1,60}$/)
    .optional(),
  visibleTo: visibleTo.optional(),
  blocks: z.array(blockSchema).max(MAX_BLOCKS),
};
const pageSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ ...page, kind: z.literal("free") }),
    z.strictObject({
      ...page,
      kind: z.literal("list"),
      tableId: target,
      /** Under the name of each entry of the list. */
      subtitleFieldId: target.optional(),
      own: own.optional(),
    }),
  ])
  .superRefine(({ kind, blocks }, context) => {
    const fail = (message: string, ...path: (string | number)[]) =>
      context.addIssue({ code: "custom", message, path });
    for (const [index, { type, x, y, w, h }] of blocks.entries()) {
      if (kind === "free" && (type === "field" || type === "linked"))
        fail("Only on a page of kind list.", "blocks", index, "type");
      if (x + w > COLUMNS)
        fail("Beyond the last column.", "blocks", index, "w");
      if (y + h > MAX_ROWS) fail("Below the last row.", "blocks", index, "h");
    }
    const lying = firstOverlap(blocks);
    if (lying) {
      const [one, other] = lying;
      fail(`Lies on the block ${one.id}.`, "blocks", blocks.indexOf(other));
    }
  });
export type AppPage = z.output<typeof pageSchema>;

export const appSchema = z
  .strictObject({
    version: z.literal(APP_FORMAT_VERSION),
    pages: z.array(pageSchema).max(MAX_PAGES),
  })
  .superRefine(({ pages }, context) => {
    const seen = new Set<string>();
    const check = (id: string, ...path: (string | number)[]) => {
      if (seen.has(id))
        context.addIssue({ code: "custom", message: "Used twice.", path });
      seen.add(id);
    };
    for (const [at, page] of pages.entries()) {
      check(page.id, "pages", at, "id");
      for (const [index, block] of page.blocks.entries())
        check(block.id, "pages", at, "blocks", index, "id");
    }
  })
  .refine((app) => bytesOf(app) <= MAX_APP_BYTES, {
    message: `At most ${MAX_APP_BYTES} bytes as JSON.`,
  });
export type AppDocument = z.output<typeof appSchema>;

export const EMPTY_APP: AppDocument = {
  version: APP_FORMAT_VERSION,
  pages: [],
};

export const bytesOf = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length;
