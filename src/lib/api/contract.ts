import { z } from "zod";
import type { TokenRight } from "@/lib/tokens/levels";
import type { ApiRoute } from "./route";

/**
 * What every endpoint file under endpoints/ builds on. The zod schemas of an endpoint validate
 * requests in its route handler and are turned into the description at /api/v1/openapi.json.
 */

export const formulaErrorSchema = z.object({
  code: z.string().meta({ description: "Stable, machine readable." }),
  start: z.int().meta({
    description: "Where it starts in the text sent, in UTF-16 units.",
  }),
  end: z.int().meta({ description: "Where it ends, exclusive." }),
  message: z.string().meta({ description: "A German sentence for people." }),
  suggestion: z
    .object({
      text: z.string().meta({ description: "A German sentence for people." }),
      replacement: z.string().optional().meta({
        description:
          "Takes the place of start to end, only when there is one way to mend it.",
      }),
    })
    .optional(),
});

const appPlace = {
  pageId: z.string().nullable().meta({ description: "The page it is on." }),
  blockId: z.string().nullable().meta({
    description: "The block it is in, null when it is about the page itself.",
  }),
};
export const appIssueSchema = z.object({
  ...appPlace,
  path: z.string().meta({
    description: "Within the document, such as pages.0.blocks.2.w.",
  }),
  message: z.string().meta({ description: "For people." }),
});
export const appGapSchema = z.object({
  ...appPlace,
  part: z
    .enum([
      "table",
      "field",
      "editable",
      "preset",
      "required",
      "own",
      "view",
      "filter",
      "rule",
      "entry",
      "grant",
      "picture",
    ])
    .meta({
      description:
        "What it is about. editable: the field cannot be written, so it is only read. required: the table demands a field that the form neither asks for nor presets, so nobody can send it. This one never refuses a document. filter: a condition of the block or of its view, without which it would show more, so it stays empty. entry: the one that a button on a page of kind free acts on. picture: the file behind the sign-in is not in the base or not an image it takes, so the color of the app is there.",
    }),
  id: z.string().meta({
    description:
      "Id of what is bound, for preset, required and filter that of the field, for a button that names no entry that of the block.",
  }),
  reason: z.enum(["missing", "unfit"]).meta({
    description:
      "missing: it is not there, or in the trash. unfit: it is there and is not what this place takes, such as a field of another type.",
  }),
  value: z
    .union([z.string(), z.number(), z.boolean()])
    .optional()
    .meta({ description: "Of a condition the single value that is missing." }),
});

export const errorSchema = z.object({
  error: z.object({
    code: z.string().meta({ description: "Stable, machine readable." }),
    message: z.string().meta({ description: "For people." }),
    field: z
      .string()
      .optional()
      .meta({ description: "The offending parameter or field, if any." }),
    next: z.string().meta({ description: "The next permitted step." }),
    currentVersion: z.int().optional().meta({
      description: "The current version, only with code version_conflict.",
    }),
    blocks: z
      .array(z.string())
      .optional()
      .meta({ description: "IDs of the blocks of a page it is about." }),
    elements: z
      .array(z.object({ id: z.string(), field: z.string().nullable() }))
      .optional()
      .meta({
        description:
          "The first elements of a board and their fields that others changed too, field null for an element that is gone. Only with code element_conflict.",
      }),
    losses: z
      .array(z.object({ id: z.string().nullable(), kind: z.string() }))
      .optional()
      .meta({
        description:
          "What the change would remove, only with code content_would_be_lost.",
      }),
    tasks: z
      .array(z.object({ id: z.string(), isInTrash: z.boolean() }))
      .optional()
      .meta({
        description:
          "With code file_attached the first of the tasks that keep files where they are. With code task_exists the one that was made from the message, left out when the account does not see it. Only with these codes.",
      }),
    refused: z
      .array(
        z.object({
          id: z.string(),
          code: z.enum(["not_found", "forbidden", "version_conflict"]),
          currentVersion: z.int().optional().meta({
            description: "Only with code version_conflict.",
          }),
        }),
      )
      .optional()
      .meta({
        description:
          "Which of several named objects keep the others from being changed, only with code items_refused.",
      }),
    current: z
      .object({ description: z.string(), descriptionRevision: z.int() })
      .optional()
      .meta({
        description:
          "The description of the task or of the entry of a base as it is now, when a change of it is refused with 409 block_conflict, revision_expired or version_conflict.",
      }),
    limit: z
      .object({
        name: z.string().meta({
          description:
            "requests, changes, search, exports, concurrent, concurrent_exports, concurrent_waits, link_previews or calendar_syncs.",
        }),
        value: z.int().meta({ description: "What the limit allows." }),
        retryAfter: z
          .int()
          .meta({ description: "Seconds to wait, like Retry-After." }),
      })
      .optional()
      .meta({
        description: "The limit it is about, only with code rate_limited.",
      }),
    lines: z.int().optional().meta({
      description:
        "How many lines of the audit log would be deleted, only with code confirmation_required.",
    }),
    messages: z.int().optional().meta({
      description:
        "How many messages of the chat would be deleted, only with code confirmation_required.",
    }),
    formulaErrors: z.array(formulaErrorSchema).optional().meta({
      description:
        "What is wrong with a formula in the order of its text, only with code invalid_formula.",
    }),
    appIssues: z.array(appIssueSchema).optional().meta({
      description:
        "Where the document of an app is not in the format, at most 20, only with code invalid_app.",
    }),
    appGaps: z.array(appGapSchema).optional().meta({
      description:
        "What the document of an app binds to that is not there or does not fit, only with code invalid_bindings.",
    }),
    workflowFindings: z
      .array(
        z.object({
          code: z.string(),
          stepId: z.string().nullable(),
          setting: z.string().nullable(),
          value: z.string().nullable(),
          message: z.string(),
        }),
      )
      .optional()
      .meta({
        description:
          "What a workflow lacks to be published, only with code workflow_incomplete.",
      }),
    matches: z
      .array(
        z.object({
          id: z.uuid(),
          shortId: z.string(),
          title: z.string(),
          project: z.object({ id: z.uuid(), name: z.string() }),
          workspace: z.object({ id: z.uuid(), name: z.string() }),
        }),
      )
      .optional()
      .meta({
        description:
          "The tasks that a short id fits, as far as the account sees them, only with code ambiguous_short_id. shortId is what the task is called now, project the one whose number was sent.",
      }),
    entry: z
      .object({
        id: z.uuid(),
        name: z.string().nullable(),
        values: z.record(z.uuid(), z.unknown()),
        state: z.string().optional(),
      })
      .optional()
      .meta({
        description:
          "The entry as the page or view of the app shows it now, only with code state_conflict.",
      }),
  }),
});

/** The version a change is based on. Optional in the body because If-Match may carry it. */
export const versionField = z.int().min(1).max(999_999_999).optional().meta({
  description:
    "The version this change is based on. Required here or in If-Match.",
});

export type Endpoint = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path parameters in braces, each with an entry in params: /api/v1/things/{thingId}. */
  path: string;
  summary: string;
  description: string;
  /** Still there for older clients, new ones use something else. */
  deprecated?: true;
  params?: z.ZodObject;
  query?: z.ZodObject;
  /** "binary": the content of a file as it is, whatever its type. */
  body?: z.ZodType | "binary";
  /** The body may be larger than what passes src/proxy.ts. The route limits it with maxBytes. */
  largeBody?: true;
  /** What a binary body holds when the file is JSON. The route does not check it. */
  jsonFile?: z.ZodType;
  /** Changes entries of bases: takes an Operation-Key, see operation-key.ts. */
  operationKey?: true;
  /** A write method that changes nothing: it takes no Idempotency-Key, nothing is stored. */
  storesNothing?: true;
  /** The request may also come without a body. */
  optionalBody?: true;
  /** The body may also be Markdown text as it is, besides the JSON of body. */
  markdownBody?: true;
  /**
   * Success responses by status, null for one without a body. "events": text/event-stream,
   * "page": the content of a page in one of its formats, "svg": an image that is text.
   */
  responses: Partial<
    Record<200 | 201 | 202, z.ZodType | "binary" | "events" | "page" | "svg">
  > & {
    204?: null;
  };
  /** Changes or deletes against a version: describes If-Match and 409. "revision": the same by that name. */
  versioned?: true | "revision";
  /**
   * Makes a write available in POST /api/v1/batch: loads its route. Only for access "any" and
   * operations that write through withActingAccount alone, because an atomic group undoes them.
   */
  batch?: () => Promise<ApiRoute>;
  /**
   * The right a token needs besides its level: what deletes, exports or imports, everything about webhooks and every
   * change of a rule. See rights.test.ts.
   */
  right?: TokenRight;
  /** A limit this call counts against besides that of all requests. The route reads it from here. */
  limit?: "search" | "exports";
  /** A GET whose answer has an ETag, so that If-None-Match gets a 304 while nothing changed. */
  revalidates?: true;
  /** The answer goes out while it is read, so the call lasts until it is sent. Implied by "binary". */
  streamed?: true;
  /** Errors beyond those every endpoint describes: 400, 401, 403, 404, 429, for writes also 422. */
  errors?: readonly (409 | 410 | 413 | 422 | 503 | 507)[];
};
