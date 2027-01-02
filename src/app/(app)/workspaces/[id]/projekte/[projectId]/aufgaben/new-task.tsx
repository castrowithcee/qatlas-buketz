"use client";

import Link from "next/link";
import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { swallowClick } from "@/app/_ui/drag";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import { newTaskPath, taskPath } from "@/lib/auth/routes";
import type { Color } from "@/lib/catalogs/rules";
import { useLastDeletion } from "../einstellungen/papierkorb/last-deletion";
import { quickAddAction, type QuickAddState } from "./actions";
import { NO_ANSWER } from "./detail/use-send";
import { offerNewTask } from "./new-task-opener";
import type { Presets } from "./presets";
import { QuickAdd } from "./quick-add";
import type { QuickAddOptions } from "./values";

/** A group of a view that new tasks are added to. */
export type NewTaskTarget = {
  key: string;
  name: string;
  presets: Presets;
  /** Of the status a new task of the group gets. */
  color?: Color;
};

/** One name that is typed, sent or was refused. */
type Entry = {
  id: number;
  target: NewTaskTarget;
  /** Before the tasks of the group instead of after them. */
  atStart: boolean;
  text: string;
  state: "open" | "sending" | "filling";
  /** Whether the next one opens once this one is sent. */
  goesOn: boolean;
  message?: string;
};
type Created = {
  id: string;
  title: string;
  key: string;
  atStart: boolean;
  color?: Color;
};

type NewTasks = {
  workspaceId: string;
  projectId: string;
  /** What stands in a group, or with null where the view shows no group for it. */
  inGroup: (
    key: string | null,
    atStart?: boolean,
  ) => { entries: Entry[]; created: Created[] };
  open: (target: NewTaskTarget, atStart: boolean) => void;
  /** As the view has it now. */
  colorOf: (target: NewTaskTarget) => Color | undefined;
  change: (id: number, text: string) => void;
  submit: (entry: Entry, goesOn: boolean) => void;
  leave: (entry: Entry) => void;
  cancel: (entry: Entry) => void;
};
const Context = createContext<NewTasks | null>(null);

export function useNewTasks(): NewTasks {
  const value = useContext(Context);
  if (!value) throw new Error("outside of NewTaskProvider");
  return value;
}

/** Whether a name is being entered in this group. Also outside of a NewTaskProvider. */
export function useIsAdding(key: string) {
  const { entries } = useContext(Context)?.inGroup(key) ?? { entries: [] };
  return entries.length > 0;
}

/** How long after the pointer is released what it was pressed on must stay where it is. */
const CLICK_MS = 300;

const isBlank = ({ text, state }: Entry) =>
  text.trim() === "" && state === "open";

/**
 * Adds tasks by their name alone, right in a view. What is typed, sent and refused is held here
 * above the groups, which can go away with any answer. How it looks is up to the view: a
 * NewTaskField per entry and a link per created task that the view does not show.
 */
export function NewTaskProvider({
  workspaceId,
  projectId,
  options,
  targets,
  fallback,
  shown,
  children,
}: {
  workspaceId: string;
  projectId: string;
  options: QuickAddOptions;
  /** The groups of the view, in their order. */
  targets: NewTaskTarget[];
  /** What a task gets without a group: the values of the filter. */
  fallback: Presets;
  /** Ids of the tasks the view shows. */
  shown: string[];
  children: ReactNode;
}) {
  const [posted, postAction] = useActionState(quickAddAction, null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [created, setCreated] = useState<Created[]>([]);
  const [said, setSaid] = useState<QuickAddState>(null);
  const lastId = useRef(0);
  /** At once, unlike the state: Enter and leaving the field come right after each other. */
  const taken = useRef(new Set<number>());
  const opener = useRef<Element | null>(null);
  const isPressed = useRef(false);
  const deleted = useLastDeletion(projectId)?.taskId;

  // Once the view has shown a task, it alone says where it is, and whether it still is.
  const isGone = ({ id }: Created) => shown.includes(id) || id === deleted;
  if (created.some(isGone)) {
    setCreated(created.filter((one) => !isGone(one)));
  }

  const update = (id: number, change: Partial<Entry>) =>
    setEntries((all) =>
      all.map((one) => (one.id === id ? { ...one, ...change } : one)),
    );
  const remove = (id: number) =>
    setEntries((all) => all.filter((one) => one.id !== id));
  const next = (target: NewTaskTarget, atStart: boolean): Entry => ({
    id: ++lastId.current,
    target,
    atStart,
    text: "",
    state: "open",
    goesOn: false,
  });

  function open(target: NewTaskTarget, atStart: boolean) {
    opener.current = document.activeElement;
    const entry = next(target, atStart);
    // At once, because phones open the keyboard only while the tap is handled.
    flushSync(() =>
      setEntries((all) => [...all.filter((one) => !isBlank(one)), entry]),
    );
  }

  const presetsOf = ({ target }: Entry) =>
    (targets.find(({ key }) => key === target.key) ?? target).presets;

  function submit(entry: Entry, goesOn: boolean) {
    const title = entry.text.trim();
    if (title === "" || taken.current.has(entry.id)) return;
    taken.current.add(entry.id);
    const presets = presetsOf(entry);
    if (options.required.some(({ name }) => !(name in presets))) {
      return update(entry.id, { state: "filling", goesOn });
    }
    const following = next(entry.target, entry.atStart);
    setEntries((all) => [
      ...all.map((one): Entry =>
        one.id === entry.id
          ? { ...one, state: "sending", message: undefined }
          : one,
      ),
      ...(goesOn ? [following] : []),
    ]);
    const form = new FormData();
    const fields = { ...presets, workspaceId, projectId, title };
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    startTransition(async () => {
      const answer = await quickAddAction(null, form).catch(() => null);
      if (answer?.taskId) return added(entry, title, answer);
      taken.current.delete(entry.id);
      // The refused one takes the focus from the next, unless that has been begun.
      setEntries((all) =>
        all
          .filter((one) => one.id !== following.id || !isBlank(one))
          .map((one) =>
            one.id === entry.id
              ? { ...one, state: "open", message: answer?.message ?? NO_ANSWER }
              : one,
          ),
      );
    });
  }

  function added(
    { id, target, atStart }: Entry,
    title: string,
    answer: NonNullable<QuickAddState>,
  ) {
    remove(id);
    setCreated((all) => [
      ...all,
      {
        id: answer.taskId!,
        title,
        key: target.key,
        atStart,
        color: target.color,
      },
    ]);
    setSaid(answer);
  }

  // Pressing elsewhere leaves the field first. If the empty row went at once, all below it would move
  // away from under the pointer, and the click would be lost.
  const left = useRef(new Set<number>());
  useEffect(() => {
    let timer: number | undefined;
    const press = () => {
      window.clearTimeout(timer);
      isPressed.current = true;
    };
    const release = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        isPressed.current = false;
        const ids = left.current;
        left.current = new Set();
        if (ids.size === 0) return;
        setEntries((all) =>
          all.filter((one) => !ids.has(one.id) || !isBlank(one)),
        );
      }, CLICK_MS);
    };
    const listening = new AbortController();
    const options = { capture: true, signal: listening.signal };
    window.addEventListener("pointerdown", press, options);
    window.addEventListener("pointerup", release, options);
    window.addEventListener("pointercancel", release, options);
    return () => {
      listening.abort();
      window.clearTimeout(timer);
    };
  }, []);

  const filling = entries.find(({ state }) => state === "filling");
  function stopFilling(entry: Entry) {
    taken.current.delete(entry.id);
    update(entry.id, {
      state: "open",
      message:
        "Noch nicht angelegt, weil Pflichtfelder leer sind. Mit der Eingabetaste füllst du sie aus.",
    });
  }
  async function addFilled(previous: QuickAddState, form: FormData) {
    const answer = await quickAddAction(previous, form);
    if (answer?.taskId && filling) {
      added(filling, String(form.get("title")), answer);
      if (filling.goesOn) {
        const following = next(filling.target, filling.atStart);
        setEntries((all) => [...all, following]);
      }
    }
    return answer;
  }

  const first = targets[0] ?? { key: "", name: "", presets: fallback };
  const openFirst = useRef(() => {});
  useEffect(() => {
    openFirst.current = () => open(first, true);
  });
  useEffect(() => offerNewTask(() => openFirst.current()), []);

  const isShown = (key: string) => targets.some((one) => one.key === key);
  const value: NewTasks = {
    workspaceId,
    projectId,
    inGroup(key, atStart) {
      const isHere = (its: string, start: boolean) =>
        key === null
          ? !isShown(its)
          : its === key && (atStart ?? start) === start;
      return {
        entries: entries.filter((one) => isHere(one.target.key, one.atStart)),
        created: created.filter((one) => isHere(one.key, one.atStart)),
      };
    },
    open,
    colorOf: (target) =>
      (targets.find(({ key }) => key === target.key) ?? target).color,
    // Changed, a refused one is as good as new: leaving it sends it again.
    change: (id, text) => update(id, { text, message: undefined }),
    submit,
    leave(entry) {
      if (isBlank(entry)) {
        if (isPressed.current) left.current.add(entry.id);
        else remove(entry.id);
      } else if (!entry.message) submit(entry, false);
    },
    cancel(entry) {
      if (taken.current.has(entry.id)) return;
      // The focus leaves the field below, which must not send it.
      taken.current.add(entry.id);
      remove(entry.id);
      if (opener.current instanceof HTMLElement) opener.current.focus();
    },
  };
  const answer = said ?? posted;
  return (
    <Context value={value}>
      {/* Carries the action reference, so that a task can also be posted without script. */}
      <form action={postAction} hidden data-new-task>
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="projectId" value={projectId} />
      </form>
      <p role="status" className="sr-only">
        {answer?.tone === "info" && answer.message}
      </p>
      {answer?.tone === "error" && (
        <div className="bg-bg rounded-box sticky top-(--top-bar) z-10">
          <Notice tone="error">{answer.message}</Notice>
        </div>
      )}
      {children}
      {filling && (
        <Sheet
          title="Neue Aufgabe"
          onClose={() => stopFilling(filling)}
          footer={null}
        >
          <QuickAdd
            workspaceId={workspaceId}
            projectId={projectId}
            options={options}
            title={filling.text.trim()}
            presets={presetsOf(filling)}
            add={addFilled}
          />
        </Sheet>
      )}
    </Context>
  );
}

/**
 * The field for the name of a new task. Enter adds it and opens the next one, Escape gives up,
 * leaving the field adds what is in it.
 */
export function NewTaskField({ entry }: { entry: Entry }) {
  const { change, submit, leave, cancel } = useNewTasks();
  const { text, state, message, target } = entry;
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const isNew = useRef(text === "");
  useEffect(() => {
    // One that is only shown elsewhere takes the focus from nothing.
    if (isNew.current || document.activeElement === document.body) {
      input.current!.focus();
    }
  }, []);
  useEffect(() => {
    if (message && document.activeElement === document.body) {
      input.current!.focus();
    }
  }, [message]);
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <input
        ref={input}
        aria-label={
          target.name
            ? `Name der neuen Aufgabe in „${target.name}“`
            : "Name der neuen Aufgabe"
        }
        aria-invalid={message ? true : undefined}
        aria-describedby={message ? errorId : undefined}
        placeholder="Name der Aufgabe"
        autoComplete="off"
        enterKeyHint="done"
        value={text}
        readOnly={state !== "open"}
        onChange={(event) => change(entry.id, event.target.value)}
        onKeyDown={(event) => {
          // The keys belong to the input method while it composes.
          if (event.nativeEvent.isComposing) return;
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Enter") submit(entry, true);
          else cancel(entry);
        }}
        onBlur={(event) => {
          // Only the window has lost the focus.
          if (document.activeElement === event.target) return;
          leave(entry);
        }}
        className={`rounded-control min-h-7 w-full min-w-0 border px-[0.4375rem] pointer-coarse:min-h-11 ${state === "open" ? "border-accent bg-bg text-fg" : "text-muted border-transparent bg-transparent"}`}
      />
      {message && (
        <span
          id={errorId}
          role="alert"
          className="text-negative text-sm break-words"
        >
          {message}
        </span>
      )}
    </span>
  );
}

/**
 * A created task that the view does not show yet. Once it does, that is another link in another place: pressed at that
 * moment, this one would miss the click, so the release clicks the other one.
 */
export function CreatedTaskLink({
  id,
  ...props
}: Omit<ComponentProps<typeof Link>, "href" | "id"> & {
  /** Of the task. */
  id: string;
}) {
  const { workspaceId, projectId } = useNewTasks();
  const href = taskPath(workspaceId, projectId, id);
  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onPointerDown={({
        currentTarget,
        button,
        ctrlKey,
        metaKey,
        shiftKey,
      }) => {
        if (button !== 0 || ctrlKey || metaKey || shiftKey) return;
        const listening = new AbortController();
        const options = { capture: true, signal: listening.signal };
        const release = () => {
          listening.abort();
          if (currentTarget.isConnected) return;
          document.querySelector<HTMLElement>(`a[href="${href}"]`)?.click();
          // It would meet whatever stands there now.
          swallowClick();
        };
        document.addEventListener("pointerup", release, options);
        document.addEventListener(
          "pointercancel",
          () => listening.abort(),
          options,
        );
      }}
    />
  );
}

/** Opens a new task at the end of a group. Without JavaScript, or in a new tab, the full form. */
export function NewTaskLink({ target }: { target: NewTaskTarget }) {
  const { workspaceId, projectId, open } = useNewTasks();
  return (
    <Link
      href={newTaskPath(workspaceId, projectId)}
      prefetch={false}
      aria-label={
        target.name
          ? `Aufgabe hinzufügen: ${target.name}`
          : "Aufgabe hinzufügen"
      }
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        open(target, false);
      }}
      className="text-faint hover:text-fg hover:bg-raise min-h-target rounded-control flex items-center gap-2.5 px-2 text-sm"
    >
      <Icon name="plus" />
      Aufgabe
    </Link>
  );
}
