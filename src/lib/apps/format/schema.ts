import { z } from "zod";
import { baseFilterSchema } from "@/lib/bases/view-options";
import { isBlockId } from "@/lib/pages/format/ids";
import { blockColorSchema } from "./colors";
import { COLUMNS, firstOverlap, MAX_BLOCK_ROWS, MAX_ROWS } from "./grid";
import { MAX_SIGN_IN_PICTURE_BYTES } from "./sign-in";

/**
 * How an app is stored: its pages and the blocks on them. Tables, fields, views and rules are named by id, and no
 * value of an entry is in here. What the app is called and who may use it is stored apart from it.
 *
 * The descriptions are for the API, whose callers build apps by them alone.
 *
 * A new optional part keeps the version. A part that means something else needs the next one, with a step in read.ts.
 * The database reads documents of this version itself for those who only use the app, in app.shown_app: it leaves out
 * parts that it does not know and shows nothing of another version.
 */

export const APP_FORMAT_VERSION = 1;
export const MAX_PAGES = 50;
export const MAX_BLOCKS = 200;
/** Of the whole document as JSON, in UTF-8. */
export const MAX_APP_BYTES = 500_000;
export const MAX_APP_TEXT = 5_000;
export const MAX_FORM_FIELDS = 100;
/** Of a form that stands in no app, as JSON in UTF-8. The database has room for its spaces as well. */
export const MAX_FORM_BYTES = 100_000;
/** Entries that a link in a form offers at once. Whoever looks for another one types a part of its name. */
export const MAX_FORM_CHOICES = 50;
export const MAX_GRANTS = 100;
const MAX_EDITABLE_FIELDS = 500;

const id = z
  .string()
  .refine(isBlockId, { message: "Not an id of 12 characters." })
  .meta({
    description:
      "Made up by whoever adds the page or block, unique in the app and the same from then on: 12 characters of a to z and 0 to 9, a letter first.",
  });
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

const own = z.array(target).min(1).max(2).meta({
  description:
    "Shows only the entries that belong to whoever uses the app. The way from an entry to its person: a field of type person of the table, or a field of type link to a table of the same base and a field of type person there.",
});
const visibleTo = unique(MAX_GRANTS).meta({
  description:
    "Who sees it, by the ids of grants of the app, never of accounts. Without it everybody who may use the app. With an empty list, or with none that is left, only those who manage the base.",
});

const frame = {
  id,
  x: z.int().min(0).meta({ description: "First column, x + w is at most 12." }),
  y: z
    .int()
    .min(0)
    .meta({
      description: `First row, y + h is at most ${MAX_ROWS}. Rows may stay empty.`,
    }),
  w: z.int().min(1).max(COLUMNS).meta({ description: "Columns, of 12." }),
  h: z.int().min(1).max(MAX_BLOCK_ROWS).meta({
    description:
      "Rows of at least 44 pixels each. They grow with what is in them, nothing scrolls by itself.",
  }),
  background: z
    .boolean()
    .optional()
    .meta({ description: "Sets the block apart by a surface of its own." }),
  visibleTo: visibleTo.optional(),
};

/** Of the blocks that can have a surface. A view has one of its own. */
const colors = {
  fill: blockColorSchema.optional().meta({
    description:
      "Color of the surface of the block, shown with or without background: a name of the palette or #rrggbb.",
  }),
  textColor: blockColorSchema.optional().meta({
    description:
      "Color of the text in the block: a name of the palette or #rrggbb.",
  }),
};

const form = {
  title: label.optional(),
  fields: z
    .array(
      z.strictObject({
        fieldId: target,
        label: label
          .optional()
          .meta({ description: "Shown instead of the name of the field." }),
        required: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(MAX_FORM_FIELDS)
    .meta({
      description:
        "What is filled in, in this order. No computed field, no file, and none of presets. A link only to entries of the same base: whoever may send the form can look for these by their name.",
    }),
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
    .optional()
    .meta({
      description:
        "Values written with every entry, which nobody who uses the app learns of. value is as in the values of an entry, for a select the id of an option that can still be chosen. computed today is for a field of type date. Not for person, link and file.",
    }),
  thanks: text(MAX_APP_TEXT)
    .optional()
    .meta({ description: "Shown once the form was sent." }),
};
type FormFields = {
  fields: { fieldId: string }[];
  presets?: { fieldId: string }[];
};
/** A field is asked for or preset, and only once. */
const namesOnce = ({ fields, presets = [] }: FormFields) => {
  const ids = [...fields, ...presets].map(({ fieldId }) => fieldId);
  return new Set(ids).size === ids.length;
};
const TWICE = { path: ["fields"], message: "A field is named twice." };

const formSchema = z
  .strictObject({
    ...frame,
    ...colors,
    type: z.literal("form"),
    tableId: target.meta({
      description: "Where every sent form adds an entry.",
    }),
    ...form,
  })
  .refine(namesOnce, TWICE)
  .meta({ description: "A form that adds an entry to a table." });

/** The same without its place in an app, for a form elsewhere. */
export const formSettingsSchema = z
  .strictObject(form)
  .refine(namesOnce, TWICE)
  .refine((settings) => bytesOf(settings) <= MAX_FORM_BYTES, {
    message: `At most ${MAX_FORM_BYTES} bytes as JSON.`,
  });
export type FormSettings = z.output<typeof formSettingsSchema>;

const blockSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      ...frame,
      ...colors,
      type: z.literal("text"),
      text: text(MAX_APP_TEXT),
      heading: z.boolean().optional(),
    })
    .meta({ description: "Plain text." }),
  z
    .strictObject({
      ...frame,
      ...colors,
      type: z.literal("field"),
      fieldId: target.meta({ description: "Of the table of the page." }),
      large: z.boolean().optional(),
      editable: z.boolean().optional().meta({
        description:
          "Lets whoever uses the app change it. Not for a computed field. Without it the field is only read.",
      }),
    })
    .meta({
      description:
        "One field of the entry that is chosen in the list. Only on a page of kind list.",
    }),
  z
    .strictObject({
      ...frame,
      ...colors,
      type: z.literal("linked"),
      fieldId: target.meta({
        description: "A field of type link of the table of the page.",
      }),
    })
    .meta({
      description:
        "The entries that the chosen one is linked with. Only on a page of kind list.",
    }),
  z
    .strictObject({
      ...frame,
      type: z.literal("view"),
      viewId: target.meta({
        description:
          "A saved view of a table of the base that is shared. A personal one is refused.",
      }),
      filter: baseFilterSchema.optional().meta({
        description:
          "Holds back more than the filter of the view does, never less.",
      }),
      own: own.optional(),
      editable: unique(MAX_EDITABLE_FIELDS).optional().meta({
        description:
          "The fields that whoever uses the app can change in it. All others are only read.",
      }),
    })
    .meta({
      description:
        "A saved view of a table. Charts and figures are views as well, with a presentation of their own.",
    }),
  formSchema,
  z
    .strictObject({
      ...frame,
      ...colors,
      type: z.literal("button"),
      ruleId: target,
      entryId: target.optional().meta({
        description:
          "The entry that it starts the rule for, of the table of the rule. Needed on a page of kind free and only there: on one of kind list it is the entry that is chosen. Nobody who uses the app learns of it.",
      }),
      label,
      color: blockColorSchema.optional().meta({
        description:
          "Color of the button itself: a name of the palette or #rrggbb.",
      }),
    })
    .meta({ description: "Starts a rule of the base." }),
]);
export type AppBlock = z.output<typeof blockSchema>;

const page = {
  id,
  name: label,
  // The library may lose it again.
  symbol: z
    .string()
    .regex(/^[a-z0-9-]{1,60}$/)
    .optional()
    .meta({
      description:
        "Name of an icon in the library of Qatlas One, a selection of Lucide, such as wine.",
    }),
  visibleTo: visibleTo.optional(),
  blocks: z.array(blockSchema).max(MAX_BLOCKS),
};
const pageSchema = z
  .discriminatedUnion("kind", [
    z
      .strictObject({ ...page, kind: z.literal("free") })
      .meta({ description: "A surface of its own, about no single entry." }),
    z
      .strictObject({
        ...page,
        kind: z.literal("list"),
        tableId: target,
        subtitleFieldId: target.optional().meta({
          description: "Shown under the name of each entry of the list.",
        }),
        own: own.optional(),
      })
      .meta({
        description:
          "The entries of a table as a list, and beside it the blocks for the one that is chosen.",
      }),
  ])
  .superRefine(({ kind, blocks }, context) => {
    const fail = (message: string, ...path: (string | number)[]) =>
      context.addIssue({ code: "custom", message, path });
    for (const [index, block] of blocks.entries()) {
      const { type, x, y, w, h } = block;
      if (kind === "free" && (type === "field" || type === "linked"))
        fail("Only on a page of kind list.", "blocks", index, "type");
      if (kind === "list" && type === "button" && block.entryId)
        fail("Only on a page of kind free.", "blocks", index, "entryId");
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

/** Longer than this no heading stays readable on a phone. */
export const MAX_SIGN_IN_HEADING = 120;
export const MAX_SIGN_IN_TEXT = 500;
export const SIGN_IN_LAYOUTS = ["left", "center", "right"] as const;
export const SIGN_IN_SCENES = ["vineyard", "cellar", "dawn"] as const;
export type SignInScene = (typeof SIGN_IN_SCENES)[number];

const signInSchema = z
  .strictObject({
    layout: z
      .enum(SIGN_IN_LAYOUTS)
      .meta({ description: "Where the inputs stand beside the background." }),
    background: z
      .discriminatedUnion("kind", [
        z
          .strictObject({ kind: z.literal("color") })
          .meta({ description: "The color of the app." }),
        z
          .strictObject({
            kind: z.literal("scene"),
            name: z.enum(SIGN_IN_SCENES),
          })
          .meta({ description: "A picture that comes with Qatlas One." }),
        z.strictObject({ kind: z.literal("file"), fileId: target }).meta({
          description: `A PNG, JPEG or WebP file of the base with at most ${MAX_SIGN_IN_PICTURE_BYTES} bytes. The version of it that is there when the app is published counts, a later one needs another publication. Once it is gone the color of the app takes its place.`,
        }),
      ])
      .meta({ description: "What is behind the sign-in or beside it." }),
    showsSymbol: z
      .boolean()
      .meta({ description: "Whether the symbol of the app stands above." }),
    heading: text(MAX_SIGN_IN_HEADING)
      .optional()
      .meta({ description: "The name of the app without it." }),
    text: text(MAX_SIGN_IN_TEXT)
      .optional()
      .meta({ description: "Under the heading, plain text." }),
    note: text(MAX_SIGN_IN_TEXT).optional().meta({
      description:
        "Under the inputs, plain text, such as whom to ask for access.",
    }),
  })
  .meta({
    description:
      "How the sign-in at the address of the app looks. Everybody who knows the address sees it, unless showsAtSignIn of the app is false. The inputs themselves are always those of Qatlas One. Without it the symbol and the name of the app stand in the middle of its color.",
  });
export type AppSignInPage = z.output<typeof signInSchema>;

export const appSchema = z
  .strictObject({
    version: z.literal(APP_FORMAT_VERSION),
    pages: z.array(pageSchema).max(MAX_PAGES),
    signIn: signInSchema.optional(),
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
