import type { AppEntry } from "@/lib/apps";
import type { AppGap, AppIssue } from "@/lib/apps/format";
import { StorageLimitError } from "@/lib/db/storage-limit";
import type { FormulaError } from "@/lib/formulas";
import type { ShortIdMatch } from "@/lib/tasks";
import type { Finding } from "@/lib/workflows/check";
import {
  DELETE_RIGHT_STATE,
  TOKEN_RIGHT_SWITCHES,
  type TokenRight,
} from "@/lib/tokens/levels";

/**
 * The one error shape of /api/v1: { error: { code, message, field?, next } }. The code is stable
 * and machine readable, message is for people, field names the offending input where there is one,
 * next says the next permitted step. Statuses: 400, 401, 403, 404, 409, 410, 413, 422, 429, 503, 507 (and 500
 * for faults). A version conflict also carries currentVersion, a refused content of a page the blocks
 * or losses it is about, that of a board the elements, a refused move of files the tasks that keep
 * them, a refused task from a message the one that was made already, a refused list of objects those that refuse, a refused description of a task the one that is
 * there now, a refused formula its errors, a refused app its issues or gaps by page and block, and a refused change
 * through an app the entry as it is now, a change that needs a confirmation how much is lost, a short id that fits
 * several tasks these.
 */

export type ApiErrorStatus =
  400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 500 | 503 | 507;

export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
    field?: string;
    next: string;
    currentVersion?: number;
  } & ApiErrorDetails;
};

/**
 * A refusal is stored under its Idempotency-Key like every answer, so nothing beyond what the same
 * request gets when it succeeds. Of pages, boards and tasks only IDs, kinds and names of fields, never content, and
 * entry is only ever added to an answer that is stored without it.
 */
type ApiErrorDetails = {
  blocks?: string[];
  elements?: { id: string; field: string | null }[];
  losses?: { id: string | null; kind: string }[];
  tasks?: { id: string; isInTrash: boolean }[];
  refused?: RefusedItem[];
  current?: { description: string; descriptionRevision: number };
  limit?: { name: LimitName; value: number; retryAfter: number };
  formulaErrors?: FormulaError[];
  appIssues?: AppIssue[];
  appGaps?: AppGap[];
  workflowFindings?: WorkflowFinding[];
  entry?: AppEntry;
  lines?: number;
  messages?: number;
  /** An answer with these is not stored either, because it holds titles. */
  matches?: MatchedTask[];
};

type WorkflowFinding = Finding & { message: string };

/** One of the tasks that a short id can mean. */
type MatchedTask = Pick<
  ShortIdMatch,
  "shortId" | "title" | "project" | "workspace"
> & { id: string };

/** One of several objects that a call names together, and why nothing was done with any of them. */
export type RefusedItem = {
  id: string;
  code: "not_found" | "forbidden" | "version_conflict";
  currentVersion?: number;
};

/** The limits a 429 may be about. */
export type LimitName =
  | "requests"
  | "changes"
  | "search"
  | "exports"
  | "concurrent"
  | "concurrent_exports"
  | "concurrent_waits"
  | "link_previews"
  | "calendar_syncs";

export type ApiErrorInit = {
  status: ApiErrorStatus;
  code: string;
  message: string;
  next: string;
  field?: string;
  currentVersion?: number;
  /** Seconds; sent as Retry-After. For 429 and 503. */
  retryAfter?: number;
} & ApiErrorDetails;

export class ApiError extends Error {
  constructor(readonly init: ApiErrorInit) {
    super(init.message);
    this.name = "ApiError";
  }
}

/** Headers every /api/v1 response carries, whatever its status. */
export const API_BASE_HEADERS = { "Cache-Control": "no-store" } as const;

export function errorBody(init: ApiErrorInit): ApiErrorBody {
  return {
    error: {
      code: init.code,
      message: init.message,
      ...(init.field === undefined ? {} : { field: init.field }),
      next: init.next,
      ...(init.currentVersion === undefined
        ? {}
        : { currentVersion: init.currentVersion }),
      ...(init.blocks === undefined ? {} : { blocks: init.blocks }),
      ...(init.elements === undefined ? {} : { elements: init.elements }),
      ...(init.losses === undefined ? {} : { losses: init.losses }),
      ...(init.tasks === undefined ? {} : { tasks: init.tasks }),
      ...(init.refused === undefined ? {} : { refused: init.refused }),
      ...(init.current === undefined ? {} : { current: init.current }),
      ...(init.limit === undefined ? {} : { limit: init.limit }),
      ...(init.formulaErrors === undefined
        ? {}
        : { formulaErrors: init.formulaErrors }),
      ...(init.appIssues === undefined ? {} : { appIssues: init.appIssues }),
      ...(init.appGaps === undefined ? {} : { appGaps: init.appGaps }),
      ...(init.workflowFindings === undefined
        ? {}
        : { workflowFindings: init.workflowFindings }),
      ...(init.entry === undefined ? {} : { entry: init.entry }),
      ...(init.lines === undefined ? {} : { lines: init.lines }),
      ...(init.messages === undefined ? {} : { messages: init.messages }),
      ...(init.matches === undefined ? {} : { matches: init.matches }),
    },
  };
}

const wholeSeconds = (seconds: number) => Math.max(1, Math.ceil(seconds));

export function errorResponse(init: ApiErrorInit): Response {
  const headers = new Headers(API_BASE_HEADERS);
  if (init.status === 401) headers.set("WWW-Authenticate", "Bearer");
  if (init.retryAfter !== undefined) {
    headers.set("Retry-After", String(wholeSeconds(init.retryAfter)));
  }
  return Response.json(errorBody(init), { status: init.status, headers });
}

/** Constructors for the usual cases, so that codes and next steps stay the same everywhere. */
export const errors = {
  invalidRequest: (message: string, field?: string, next?: string) =>
    new ApiError({
      status: 400,
      code: "invalid_request",
      message,
      field,
      next: next ?? "Correct the request and send it again.",
    }),
  ambiguousShortId: (tasks: ShortIdMatch[], field: string) =>
    new ApiError({
      status: 400,
      code: "ambiguous_short_id",
      message: "The short id fits several tasks.",
      field,
      next: "Send the id of the one that is meant, they are in 'matches'.",
      matches: tasks.map(({ taskId, shortId, title, project, workspace }) => ({
        id: taskId,
        shortId,
        title,
        project,
        workspace,
      })),
    }),
  unauthenticated: (message = "Authentication is required.") =>
    new ApiError({
      status: 401,
      code: "unauthenticated",
      message,
      next: "Send a valid token as 'Authorization: Bearer <token>' or sign in.",
    }),
  tokenExpired: () =>
    new ApiError({
      status: 401,
      code: "token_expired",
      message: "The token has expired.",
      next: "Ask the person it belongs to for a later expiry date, under Agents und Tokens in their account. The token itself stays the same.",
    }),
  forbidden: (
    message = "The account may not do this.",
    next = "Ask a workspace admin for the required permission.",
  ) => new ApiError({ status: 403, code: "forbidden", message, next }),
  totpRequired: () =>
    new ApiError({
      status: 403,
      code: "totp_required",
      message:
        "Administration needs an account with two-factor authentication.",
      next: "Sign in as the account and set up two-factor authentication.",
    }),
  linkPreviewsDisabled: () =>
    new ApiError({
      status: 403,
      code: "link_previews_disabled",
      message: "Link previews are turned off on this instance.",
      next: "Ask an instance admin to turn link previews on.",
    }),
  // Only for whoever uploaded the file, it does not exist for anybody else.
  fileBlocked: (threat: string) =>
    new ApiError({
      status: 403,
      code: "file_blocked",
      message: `The virus scan blocked the file: ${threat}.`,
      next: "Upload a clean version of the file.",
    }),
  // Must tell nothing about the places, their names or number.
  groupNotAssignable: () =>
    new ApiError({
      status: 403,
      code: "group_not_assignable",
      message: "The group gives rights that the account may not give.",
      next: "Ask an owner of the workspace to add the member.",
    }),
  tokenNotAllowed: () =>
    new ApiError({
      status: 403,
      code: "token_not_allowed",
      message: "This operation is not available with an API token.",
      next: "Sign in as a person and do this in the app.",
    }),
  tokenReadOnly: () =>
    new ApiError({
      status: 403,
      code: "token_read_only",
      message: "This API token may only read.",
      next: "Use a token that is not limited to reading.",
    }),
  tokenWithoutChat: () =>
    new ApiError({
      status: 403,
      code: "token_not_allowed",
      message: "This API token has no access to the chat.",
      next: "Give the token the level read or write for the chat under /konto/tokens, or use a token that has it.",
    }),
  tokenReadsChat: () =>
    new ApiError({
      status: 403,
      code: "token_read_only",
      message: "This API token may only read in the chat.",
      next: "Give the token the level write for the chat under /konto/tokens, or use a token that has it.",
    }),
  tokenRightMissing: (right: TokenRight) =>
    new ApiError({
      status: 403,
      code: "token_right_missing",
      message: `This API token lacks the right to ${right}, the switch "${TOKEN_RIGHT_SWITCHES[right]}" is off.`,
      next: "Turn the switch on for the token under /konto/tokens, or use a token that has it.",
    }),
  originMismatch: () =>
    new ApiError({
      status: 403,
      code: "origin_mismatch",
      message: "The request does not come from this application's origin.",
      next: "Send write requests from the application itself or authenticate with a token.",
    }),
  notFound: (message = "The resource does not exist.") =>
    new ApiError({
      status: 404,
      code: "not_found",
      message,
      next: "Check the path and the id, they may also be hidden from this account.",
    }),
  conflict: (message: string, field?: string, next?: string) =>
    new ApiError({
      status: 409,
      code: "conflict",
      message,
      field,
      next: next ?? "Reload the resource and retry with its current state.",
    }),
  threadNeedsPerson: () =>
    new ApiError({
      status: 409,
      code: "thread_needs_person",
      message:
        "The last ten messages in this thread are from agents. It takes no more of them until a person writes there.",
      next: "Stop writing in this thread. Once a person replies there, the chat-inbox of the workspace tells of it. If something is urgent, write to the responsible person in the conversation with it.",
    }),
  tokenOnly: () =>
    new ApiError({
      status: 403,
      code: "token_required",
      message: "This operation is for agents and needs an API token.",
      next: "Send the token of an agent as 'Authorization: Bearer <token>'.",
    }),
  workflowIncomplete: (findings: WorkflowFinding[]) =>
    new ApiError({
      status: 422,
      code: "workflow_incomplete",
      message: `The workflow cannot be published: ${findings
        .map(({ stepId, message }) =>
          stepId === null ? message : `Step '${stepId}': ${message}`,
        )
        .join(" ")}`,
      next: "Change the document as workflowFindings say and publish it again.",
      workflowFindings: findings,
    }),
  /** taskId: null when the account does not see it. */
  taskExists: (taskId: string | null) =>
    new ApiError({
      status: 409,
      code: "task_exists",
      message: "A task was made from this message already.",
      next: taskId
        ? "Use the task in 'tasks', or move it to the trash first."
        : "Nothing to do. The account does not see the task.",
      ...(taskId && { tasks: [{ id: taskId, isInTrash: false }] }),
    }),
  /** A shorter time of the audit log than the one confirmed would delete. */
  confirmationRequired: (lines: number) =>
    new ApiError({
      status: 409,
      code: "confirmation_required",
      message: `Nothing was changed. ${lines} lines of the audit log would be deleted for good.`,
      field: "confirmed",
      next: "Send the change again with the number in 'lines' as confirmed and a new Idempotency-Key.",
      lines,
    }),
  messagesLost: (messages: number) =>
    new ApiError({
      status: 409,
      code: "confirmation_required",
      message: `Nothing was changed. ${messages} messages would be deleted for good.`,
      field: "confirmed",
      next: "Send the change again with the number in 'messages' as confirmed and a new Idempotency-Key.",
      messages,
    }),
  /** With the first of the tasks. */
  fileAttached: (tasks: NonNullable<ApiErrorDetails["tasks"]>, total: number) =>
    new ApiError({
      status: 409,
      code: "file_attached",
      message: `Nothing was changed. ${total} tasks that are not in the target have one of the files attached and would lose it.`,
      next: "Put the tasks into the target project too, or detach the files first.",
      tasks,
    }),
  itemsRefused: (refused: RefusedItem[]) =>
    new ApiError({
      status: 409,
      code: "items_refused",
      message: `Nothing was changed. ${refused.length} of the named objects cannot take part.`,
      next: "Leave out those in 'refused', or read them again and send their current versions.",
      refused,
    }),
  groupRolledBack: () =>
    new ApiError({
      status: 409,
      code: "group_rolled_back",
      message:
        "Not applied, because another operation of its atomic group failed.",
      next: "Correct the failed operation and send the whole group again in a new batch.",
    }),
  versionConflict: (
    currentVersion: number,
    current?: ApiErrorDetails["current"],
  ) =>
    new ApiError({
      status: 409,
      code: "version_conflict",
      message: "The resource was changed in the meantime.",
      field: "version",
      next: "Reload the resource, reapply the change to its current version and send it with a new Idempotency-Key.",
      currentVersion,
      current,
    }),
  /** The page is protected against changes. `next`: for who cannot end that. */
  pageLocked: (
    next = "Leave the page as it is unless the change is wanted all the same. Then unlock it with PUT /api/v1/pages/{pageId}/protection and send the change with a new Idempotency-Key.",
  ) =>
    new ApiError({
      status: 409,
      code: "page_locked",
      message: "Nothing was changed. The page is locked against changes.",
      next,
    }),
  /** The base, or another one that is concerned, is protected against changes. Never tells which one or who may. */
  baseProtected: (status: "locked" | "restricted") =>
    status === "locked"
      ? new ApiError({
          status: 409,
          code: "base_locked",
          message:
            "Nothing was changed. The base or another one that this concerns is locked against changes.",
          next: "Leave the base as it is unless the change is wanted all the same. Then unlock it with PUT /api/v1/bases/{baseId}/protection and send the change with a new Idempotency-Key.",
        })
      : new ApiError({
          status: 403,
          code: "base_restricted",
          message:
            "Nothing was changed. Only certain people may change the base or another one that this concerns.",
          next: "Leave the base as it is, or ask whoever manages it to add the account to those who may change it. GET /api/v1/bases/{baseId}/protection tells more.",
        }),
  /** Only others may change a page that is concerned. Never tells which one or who. `next`: for shares. */
  pageRestricted: (
    next = "Leave the page as it is, or ask whoever manages its place to add the account to those who may change it. GET /api/v1/pages/{pageId}/protection tells more.",
  ) =>
    new ApiError({
      status: 403,
      code: "page_restricted",
      message:
        "Nothing was changed. Only certain people may change the page or another one that this concerns.",
      next,
    }),
  /** The same for taking it to another place, which whoever is on its list may not do. */
  pageRestrictedToPlace: () =>
    new ApiError({
      status: 403,
      code: "page_restricted",
      message:
        "Nothing was changed. Only certain people may change the page or one that comes along, and only whoever manages its place takes it to another one.",
      next: "Leave the page in its place, or ask whoever manages that to move it.",
    }),
  /** Into or out of a personal area. `next`: how to copy it instead. */
  copyOnly: (next: string) =>
    new ApiError({
      status: 403,
      code: "copy_only",
      message:
        "Nothing was changed. Only whoever manages the place something lies in moves it into or out of a personal area.",
      next,
    }),
  stateConflict: (entry?: AppEntry) =>
    new ApiError({
      status: 409,
      code: "state_conflict",
      message:
        "Nothing was changed. Others changed one of these fields in the meantime.",
      field: "state",
      next: "Apply the change to entry and send it with its state and a new Idempotency-Key.",
      entry,
    }),
  cursorExpired: () =>
    new ApiError({
      status: 410,
      code: "cursor_expired",
      message: "Changes after this cursor are no longer complete.",
      field: "after",
      next: "Call without 'after' for a new cursor, then reload all data and continue from there.",
    }),
  tooLarge: (message: string, field: string, next: string) =>
    new ApiError({ status: 413, code: "too_large", message, field, next }),
  idempotencyKeyRequired: () =>
    new ApiError({
      status: 400,
      code: "idempotency_key_required",
      message: "Write requests need an Idempotency-Key header.",
      field: "Idempotency-Key",
      next: "Send a new unique key per intended change and the same key when repeating it.",
    }),
  idempotencyKeyReused: () =>
    new ApiError({
      status: 422,
      code: "idempotency_key_reused",
      message: "This Idempotency-Key was already used for another request.",
      field: "Idempotency-Key",
      next: "Use a new key for a new request. Repeat a request unchanged.",
    }),
  rateLimited: (
    retryAfter: number,
    limit?: { name: LimitName; value: number },
    message = "Too many requests.",
    /** Another way to go on, a sentence. */
    hint?: string,
  ) => {
    const seconds = wholeSeconds(retryAfter);
    const next = `Wait ${seconds} seconds (see Retry-After) and retry.`;
    return new ApiError({
      status: 429,
      code: "rate_limited",
      message,
      next: hint ? `${next} ${hint}` : next,
      retryAfter,
      ...(limit ? { limit: { ...limit, retryAfter: seconds } } : {}),
    });
  },
  /** Not stored either: there may be room later. Never tells how much is stored or left. */
  storageLimitReached: () =>
    new ApiError({
      status: 507,
      code: "storage_limit_reached",
      message:
        "Nothing was stored. The workspace has reached the limit of its storage.",
      next: "Delete something for good, the trash counts as well, or ask an instance admin for a higher limit. Then repeat the request unchanged.",
    }),
  /** Not stored, so a repetition with the same Idempotency-Key executes. */
  unavailable: (
    retryAfter = 5,
    message = "There is no capacity for this request at the moment.",
  ) =>
    new ApiError({
      status: 503,
      code: "unavailable",
      message,
      next: "Repeat the request unchanged, see Retry-After.",
      retryAfter,
    }),
  /** Asking again changes nothing. */
  calculationTooLong: () =>
    new ApiError({
      status: 422,
      code: "calculation_too_long",
      message:
        "The formulas that the request filters, sorts, groups or summarizes by take too long for all entries of the table.",
      next: "Narrow the filter by other fields, or simplify the formula.",
    }),
  internal: () =>
    new ApiError({
      status: 500,
      code: "internal",
      message: "The request could not be processed.",
      next: "Retry later. If it persists, tell the operator.",
    }),
};

/** What an operation throws instead of returning it as a refusal, any other error as it is. */
export const namedRefusal = (error: unknown): unknown => {
  if (error instanceof StorageLimitError) return errors.storageLimitReached();
  return (error as { code?: unknown } | null)?.code === DELETE_RIGHT_STATE
    ? errors.tokenRightMissing("delete")
    : error;
};
