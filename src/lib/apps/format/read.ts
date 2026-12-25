import type { z } from "zod";
import { APP_FORMAT_VERSION, appSchema, type AppDocument } from "./schema";

type Stored = { version: number } & Record<string, unknown>;
/** By the version they start from. Each one leads to the next and leaves what it is given as it is. */
export type Steps = Record<number, (document: Stored) => object>;

/** Empty as long as there is only the first version. */
const STEPS: Steps = {};

/** What is wrong with a document, and where as far as that can be told. */
export type AppIssue = {
  pageId: string | null;
  blockId: string | null;
  /** From the document on, such as "pages.0.blocks.2.w". */
  path: string;
  message: string;
};
const MAX_ISSUES = 20;

export type ReadApp =
  { ok: true; app: AppDocument } | { ok: false; issues: AppIssue[] };

const isStored = (value: unknown): value is Stored =>
  typeof value === "object" &&
  value !== null &&
  "version" in value &&
  Number.isInteger(value.version);

/** The document in the latest version, or as far as steps lead. */
export function upgrade(input: Stored, steps: Steps, latest: number): Stored {
  let document = input;
  while (document.version < latest) {
    const step = steps[document.version];
    if (!step) break;
    document = { ...step(document), version: document.version + 1 };
  }
  return document;
}

/** Reads a document of any version up to the latest one. What is written afterwards is always the latest. */
export function readApp(input: unknown, steps: Steps = STEPS): ReadApp {
  const document = isStored(input)
    ? upgrade(input, steps, APP_FORMAT_VERSION)
    : input;
  const parsed = appSchema.safeParse(document);
  return parsed.success
    ? { ok: true, app: parsed.data }
    : { ok: false, issues: describe(document, parsed.error.issues) };
}

const describe = (document: unknown, issues: z.core.$ZodIssue[]): AppIssue[] =>
  issues.slice(0, MAX_ISSUES).map(({ path, message }) => {
    const idAt = (list: string, depth: number) => {
      if (path[depth - 2] !== list || path.length < depth) return null;
      let node = document;
      for (const key of path.slice(0, depth))
        node = (node as Record<PropertyKey, unknown> | undefined)?.[key];
      const id = (node as { id?: unknown } | null | undefined)?.id;
      return typeof id === "string" ? id.slice(0, 50) : null;
    };
    return {
      pageId: idAt("pages", 2),
      blockId: idAt("blocks", 4),
      path: path.map(String).join("."),
      message,
    };
  });
