import type {
  AppEditor,
  AppEditorDraft,
  AppPublicationState,
} from "@/lib/apps";
import type { AppDocument, AppGap, AppIssue } from "@/lib/apps/format";
import { isSame } from "@/lib/boards/format/element";
import { actorLabel } from "@/lib/tasks/actor-label";
import {
  editHistory,
  startHistory,
  type History,
  type HistoryAction,
} from "./history";

/**
 * The draft of an app while it is being edited: stores it by itself, one time after the other, and follows what others
 * store. It lives beside React, so that what is not stored yet outlasts the page that shows it.
 */

/** The answer to a draft that was sent, based on the version that the editor knows. */
export type SaveAnswer =
  /** draft: as it is now, already with a later version when somebody else was quick. */
  | {
      status: "saved";
      version: number;
      draft: AppEditorDraft;
      publication?: AppPublicationState;
    }
  /** Somebody else has stored another one. */
  | { status: "conflict"; draft: AppEditorDraft }
  /** Something in it cannot be stored. */
  | { status: "refused"; gaps: AppGap[]; issues: AppIssue[] }
  | { status: "archived" }
  /** The app is not there any more, or not for the account. */
  | { status: "gone" }
  | { status: "signed_out" };

/** The answer to bringing a version back as the draft. */
export type RestoreAnswer =
  /** restored: the version is the draft now. conflict: somebody else has stored another one. */
  | { status: "restored" | "conflict"; draft: AppEditorDraft }
  | { status: "archived" | "not_found" | "signed_out" };

/** Both fail when no answer comes. */
export type DraftServer = {
  save: (sent: {
    version: number;
    document: AppDocument;
  }) => Promise<SaveAnswer>;
  /** Null when the app is not there any more, undefined when that cannot be told. */
  load: () => Promise<AppEditor | null | undefined>;
};

export type Problem =
  | { kind: "no_answer" | "signed_out" | "archived" }
  | { kind: "refused"; gaps: AppGap[]; issues: AppIssue[] };

export type DraftState = Omit<AppEditor, "draft"> & {
  history: History;
  /** What the server told last of the stored draft. Its document can be an earlier one than that of history. */
  draft: AppEditorDraft;
  isSaved: boolean;
  /** Why it is not saved, null as long as that is just a matter of time. */
  problem: Problem | null;
  /** Of somebody else, stored while the own one was not. Nothing is saved until somebody decides. */
  conflict: { draft: AppEditorDraft; by: string } | null;
  /** What has just happened to the document that the account did not do itself. */
  news: string | null;
  isGone: boolean;
};

export const SAVE_AFTER_MS = 800;
export const RETRY_MS = 2_000;
export const RETRY_MAX_MS = 30_000;
/** How long whoever leaves waits for the last answer. */
export const LEAVE_MS = 4_000;

/** The old object for everything that says the same, so that nobody draws it anew. */
function share<T>(old: T, next: T): T {
  if (isSame(old, next)) return old;
  if (Array.isArray(old) && Array.isArray(next)) {
    const byId = new Map(old.map((one) => [one?.id ?? one, one]));
    return next.map((one) => share(byId.get(one?.id ?? one), one)) as T;
  }
  if (!old || !next || typeof old !== "object" || typeof next !== "object") {
    return next;
  }
  return Object.fromEntries(
    Object.entries(next).map(([key, value]) => [
      key,
      share((old as Record<string, unknown>)[key], value),
    ]),
  ) as T;
}

/** Whoever stored a draft, as the beginning of a sentence. */
const whoStored = (
  { changedBy }: Pick<AppEditorDraft, "changedBy">,
  accountId: string,
) =>
  changedBy.type === "account" && changedBy.account?.id === accountId
    ? "Du hast den Entwurf an anderer Stelle geändert"
    : `${actorLabel(changedBy)} hat den Entwurf geändert`;

export function createDraftSession(
  accountId: string,
  { draft, ...rest }: AppEditor,
  server: DraftServer,
) {
  let state: DraftState = {
    ...rest,
    history: startHistory(draft.document),
    draft,
    isSaved: true,
    problem: null,
    conflict: null,
    news: null,
    isGone: false,
  };
  const listeners = new Set<() => void>();
  /** The version that the next save is based on, and what it holds. */
  let { version, document: stored } = draft;
  /** Sent since that version, and it is not known whether they were stored. */
  let unanswered: AppDocument[] = [];
  let isSending = false;
  let isLoading = false;
  /** Something may have changed while the draft was on its way in either direction. */
  let mustLoad = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = RETRY_MS;

  const isDirty = () => !isSame(state.history.document, stored);

  function update(next: Partial<DraftState>) {
    state = { ...state, ...next };
    const isSaved = !isSending && state.conflict === null && !isDirty();
    state = { ...state, isSaved, ...(isSaved && { problem: null }) };
    for (const listener of listeners) listener();
  }

  function saveIn(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), ms);
  }

  /** What is drawn, from a draft that the server told. */
  const drawn = (next: AppEditorDraft) => ({ draft: share(state.draft, next) });

  function receive(next: AppEditorDraft) {
    // It was on its way while something later was stored.
    if (next.version < version) return;
    if (next.version === version) return update(drawn(next));
    const { document } = next;
    const sent = unanswered.find((one) => isSame(document, one));
    const own = state.history.document;
    const isHere = isSame(document, own);
    if (!sent && !isHere && isDirty()) {
      // The latest one counts, also when they were several.
      clearTimeout(timer);
      const by = whoStored(next, accountId);
      return update({ conflict: { draft: next, by }, news: null });
    }
    version = next.version;
    stored = isHere ? own : (sent ?? document);
    unanswered = [];
    if (sent || isHere) {
      update({ ...drawn(next), conflict: null, problem: null });
      if (isDirty()) saveIn(0);
      return;
    }
    update({
      ...drawn(next),
      history: editHistory(state.history, { type: "take", document }),
      conflict: null,
      news: `${whoStored(next, accountId)}. Du siehst jetzt den neuen Stand.`,
    });
  }

  function answered(answer: SaveAnswer, sent: AppDocument) {
    switch (answer.status) {
      case "saved":
        delay = RETRY_MS;
        version = answer.version;
        stored = sent;
        unanswered = [];
        update({
          problem: null,
          ...(answer.publication && {
            app: { ...state.app, publication: answer.publication },
          }),
        });
        receive(answer.draft);
        if (!state.conflict && isDirty()) saveIn(SAVE_AFTER_MS);
        return;
      case "conflict":
        return receive(answer.draft);
      case "refused": {
        unanswered = [];
        const { gaps, issues } = answer;
        update({ problem: { kind: "refused", gaps, issues } });
        // What was changed since can be what was in the way.
        if (state.history.document !== sent) saveIn(SAVE_AFTER_MS);
        return;
      }
      case "archived":
        unanswered = [];
        return update({ isArchived: true, problem: { kind: "archived" } });
      case "signed_out":
        return update({ problem: { kind: "signed_out" } });
      case "gone":
        return update({ isGone: true });
    }
  }

  async function save() {
    clearTimeout(timer);
    timer = undefined;
    if (isSending || state.conflict || state.isArchived || state.isGone) return;
    if (!isDirty()) return;
    const sent = state.history.document;
    isSending = true;
    unanswered.push(sent);
    update({});
    const answer = await server
      .save({ version, document: sent })
      .catch(() => null);
    isSending = false;
    if (answer) answered(answer, sent);
    else {
      update({ problem: { kind: "no_answer" } });
      saveIn(delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    }
    if (mustLoad) void load();
  }

  async function load() {
    mustLoad = isSending || isLoading;
    if (mustLoad || state.isGone) return;
    isLoading = true;
    // Without an answer the change is told again, or found with the next save.
    const next = await server.load().catch(() => undefined);
    isLoading = false;
    // What was sent meanwhile may be in it already, which only its answer tells.
    if (isSending) mustLoad = true;
    else if (next) receiveAll(next);
    else if (next === null) update({ isGone: true });
    if (mustLoad && !isSending) void load();
  }

  function receiveAll({ draft, options, app, isArchived }: AppEditor) {
    const wasArchived = state.isArchived;
    update({
      options: share(state.options, options),
      app: share(state.app, app),
      isArchived,
      ...(isArchived !== wasArchived && {
        problem: isArchived ? { kind: "archived" } : null,
      }),
    });
    receive(draft);
    if (wasArchived && !isArchived && isDirty()) saveIn(0);
  }

  /** Saves what is left, and tells whether nothing is. */
  function settle(): Promise<boolean> {
    void save();
    if (state.isSaved) return Promise.resolve(true);
    return new Promise((resolve) => {
      const isOver = () =>
        state.isSaved || state.problem !== null || state.conflict !== null;
      const end = () => {
        clearTimeout(limit);
        listeners.delete(check);
        resolve(state.isSaved);
      };
      const check = () => {
        if (isOver()) end();
      };
      const limit = setTimeout(end, LEAVE_MS);
      listeners.add(check);
      check();
    });
  }

  /**
   * Brings a version back as the draft, as a step of its own that undo takes back. Never past anything that is not
   * stored yet.
   */
  async function restore(
    send: (version: number) => Promise<RestoreAnswer>,
  ): Promise<RestoreAnswer["status"] | "unsaved" | "no_answer"> {
    if (state.isArchived) return "archived";
    if (!(await settle()) || isSending || state.conflict) return "unsaved";
    isSending = true;
    update({});
    const answer = await send(version).catch(() => null);
    isSending = false;
    if (answer?.status === "restored" && !isDirty()) {
      const { document } = answer.draft;
      version = answer.draft.version;
      stored = document;
      unanswered = [];
      const history = isSame(state.history.document, document)
        ? state.history
        : editHistory(state.history, {
            type: "edit",
            change: () => document,
          });
      update({ ...drawn(answer.draft), history, news: null });
    } else if (answer && "draft" in answer) receive(answer.draft);
    update({});
    // Also tells what became of it without an answer.
    void load();
    return answer?.status ?? "no_answer";
  }

  const warn = (event: BeforeUnloadEvent) => {
    if (!state.isSaved && !state.isGone) event.preventDefault();
  };
  const goOn = () => {
    if (state.problem && state.problem.kind !== "refused") void save();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") void save();
    else goOn();
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getState: () => state,
    /** The version that is known to be stored. */
    getVersion: () => version,

    edit(action: Extract<HistoryAction, { type: "edit" | "undo" | "redo" }>) {
      if (state.isArchived || state.isGone) return;
      const before = state.history;
      const history = editHistory(before, action);
      if (history === before) return;
      const steps = { undo: before.past, redo: before.future, edit: [] };
      const isForeign = steps[action.type].at(-1)?.isForeign;
      update({
        history,
        news: isForeign
          ? action.type === "undo"
            ? "Du hast zurückgenommen, was an anderer Stelle geändert wurde. „Wiederholen“ holt es zurück."
            : "Du siehst wieder, was an anderer Stelle geändert wurde."
          : null,
        // Judged anew with the next save.
        ...(state.problem?.kind === "refused" && { problem: null }),
      });
      if (!state.conflict && isDirty()) saveIn(SAVE_AFTER_MS);
    },
    /** Once a conflict is there: goes on with what the other one has stored. */
    takeTheirs() {
      const theirs = state.conflict?.draft;
      if (!theirs) return;
      version = theirs.version;
      stored = theirs.document;
      unanswered = [];
      const action = { type: "take", document: stored } as const;
      update({
        ...drawn(theirs),
        history: editHistory(state.history, action),
        conflict: null,
        problem: null,
      });
    },
    /** Or stores the own one over it. */
    keepMine() {
      const theirs = state.conflict?.draft;
      if (!theirs) return;
      version = theirs.version;
      stored = theirs.document;
      unanswered = [];
      update({
        ...drawn(theirs),
        history: editHistory(state.history, { type: "keep", over: stored }),
        conflict: null,
        problem: null,
      });
      void save();
    },
    dismissNews: () => update({ news: null }),
    save: () => void save(),
    /** Somebody else may have changed something. */
    load: () => void load(),
    /** The page was opened again with what the server has now. */
    receive: receiveAll,

    settle,
    restore,
    /** What is stored is what is in use now. */
    published() {
      update({
        app: { ...state.app, isPublished: true, publication: "unchanged" },
      });
      void load();
    },
    /** Follows the window until the returned function is called. */
    attach() {
      window.addEventListener("beforeunload", warn);
      window.addEventListener("online", goOn);
      document.addEventListener("visibilitychange", onVisibility);
      return () => {
        clearTimeout(timer);
        window.removeEventListener("beforeunload", warn);
        window.removeEventListener("online", goOn);
        document.removeEventListener("visibilitychange", onVisibility);
      };
    },
  };
}

export type DraftSession = ReturnType<typeof createDraftSession>;
