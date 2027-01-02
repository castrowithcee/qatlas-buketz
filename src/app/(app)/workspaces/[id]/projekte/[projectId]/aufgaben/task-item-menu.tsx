"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { COPY, copyLink, copyText } from "@/app/_ui/copy-link";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Icon } from "@/app/_ui/icons";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { peopleItems, usePeopleSearch } from "@/app/_ui/people-search";
import { useShownShortId } from "@/app/_ui/short-id";
import { Status } from "@/app/_ui/status";
import { offerUndo } from "@/app/_ui/undo";
import { useWatch, withWatch, type Tell } from "@/app/_ui/watch";
import { taskPath } from "@/lib/auth/routes";
import { restoreTaskAction } from "../einstellungen/papierkorb/actions";
import type { TaskDate } from "@/lib/tasks/rules";
import { saveValueAction } from "./actions";
import { useMove } from "./arrange";
import { ControlInput } from "./control-input";
import { takeBack } from "./deadline-move";
import { DeleteTask } from "./detail/delete-task";
import { NO_ANSWER } from "./detail/use-send";
import type { MoveChoice } from "./move-target";
import { useProjectMove } from "./project-move";
import { useSchedule } from "./schedule-context";
import { useSetStatus } from "./status-change";
import { statusesBeside } from "./task-lists";
import type { StatusChoice } from "./status-menu";
import { addSubtaskAction } from "./subtask-actions";
import {
  changedControls,
  dateValues,
  displayValue,
  readValues,
  toChange,
  type Choice,
  type Control,
} from "./values";

/** A task of a view as far as its menu needs it. */
export type MenuTask = {
  id: string;
  shortId: string;
  title: string;
  version: number;
  status: string;
  assignee: string | null;
  deadline: TaskDate | null;
  /** The one it is opened and changed in. */
  projectId: string;
};

const COPY_ID = "copy-id";

/** What a sheet is needed for. */
type Asked = "subtask" | "deadline" | "delete";
type Said = {
  tone: "info" | "error";
  text: string;
  /** The view shows it as well: only for screen readers. */
  quiet?: boolean;
};
type TaskMenus = {
  statuses: StatusChoice[];
  /** Those whose names are known, at least of whom the tasks are assigned to. */
  people: Choice[];
  /** A choice was made in the menu of this entry. */
  begin: (entry: string) => void;
  tell: Tell;
  assign: (task: MenuTask, person: string) => void;
  copy: (task: MenuTask) => void;
  ask: (what: Asked, task: MenuTask) => void;
};
const Context = createContext<TaskMenus | null>(null);

function formOf(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

/**
 * Around the tasks of a view: carries out what is chosen in a TaskItemMenu. Sheets and messages
 * live here and not in the rows, which go with the tasks.
 */
export function TaskMenusProvider({
  workspaceId,
  statuses,
  people,
  children,
}: {
  workspaceId: string;
  statuses: StatusChoice[];
  people: Choice[];
  children: ReactNode;
}) {
  const router = useRouter();
  const [said, setSaid] = useState<Said | null>(null);
  const [asked, setAsked] = useState<{ what: Asked; task: MenuTask } | null>(
    null,
  );
  const root = useRef<HTMLDivElement>(null);
  const used = useRef<string | null>(null);

  // What was chosen can take the row to another group or away, and the focus must not go with it.
  useEffect(() => {
    const entry = used.current;
    if (entry === null || document.activeElement !== document.body) return;
    used.current = null;
    const buttons = [
      ...root.current!.querySelectorAll<HTMLElement>(
        `[data-task-menu="${CSS.escape(entry)}"] > button`,
      ),
    ];
    // The calendar has a second one, which shows on a phone instead.
    const shown = buttons.find((one) => one.getClientRects().length > 0);
    (shown ?? buttons[0] ?? root.current!).focus({ preventScroll: true });
  });

  const addressOf = ({ projectId, id }: MenuTask) => ({
    workspaceId,
    projectId,
    taskId: id,
  });

  async function assign(task: MenuTask, person: string) {
    const answer = await saveValueAction(
      null,
      formOf({
        ...addressOf(task),
        control: "assignee",
        assignee: person,
        base: JSON.stringify({
          assignee: task.assignee ? [task.assignee] : [],
        }),
      }),
    ).catch(() => null);
    if (answer?.status === "saved") {
      return setSaid({
        tone: "info",
        text: "Zuständig geändert.",
        quiet: true,
      });
    }
    setSaid({
      tone: "error",
      text: !answer
        ? NO_ANSWER
        : answer.current
          ? "Zuständig wurde inzwischen geändert. Du siehst den aktuellen Stand, wähle bei Bedarf erneut."
          : answer.message,
    });
  }

  function rescheduled(
    task: MenuTask,
    before: TaskDate | null,
    version: number,
  ) {
    setAsked(null);
    offerUndo({
      text: `Deadline von „${task.title}“ geändert.`,
      undo: () => takeBack({ version, deadline: before }, addressOf(task)),
    });
  }

  function deleted(task: MenuTask, version: number) {
    setAsked(null);
    router.refresh();
    offerUndo({
      text: `„${task.title}“ gelöscht.`,
      undo: async () => {
        const { projectId, taskId } = addressOf(task);
        const answer = await restoreTaskAction(
          null,
          formOf({ projectId, taskId, version: String(version) }),
        );
        return answer.status === "restored"
          ? { ok: true, message: `„${answer.title}“ ist wiederhergestellt.` }
          : { ok: false, message: answer.message };
      },
    });
  }

  const value: TaskMenus = {
    statuses,
    people,
    begin(entry) {
      used.current = entry;
      setSaid(null);
    },
    tell: (tone, text) => setSaid({ tone, text }),
    assign: (task, person) => void assign(task, person),
    copy: async ({ projectId, id }) =>
      setSaid(await copyLink(taskPath(workspaceId, projectId, id))),
    ask: (what, task) => setAsked({ what, task }),
  };
  return (
    <div
      ref={root}
      tabIndex={-1}
      // Whoever goes on elsewhere does not want the focus back.
      onPointerDown={() => (used.current = null)}
      className="flex min-w-0 flex-col gap-2 outline-none"
    >
      {said && (
        <div
          className={
            said.quiet
              ? "sr-only"
              : "bg-bg rounded-box sticky top-(--top-bar) z-10"
          }
        >
          <Notice tone={said.tone}>{said.text}</Notice>
        </div>
      )}
      <Context value={value}>{children}</Context>
      {asked?.what === "subtask" && (
        <SubtaskSheet
          task={asked.task}
          address={addressOf(asked.task)}
          onClose={() => setAsked(null)}
          onAdded={(text) => {
            setAsked(null);
            setSaid({ tone: "info", text, quiet: true });
          }}
        />
      )}
      {asked?.what === "deadline" && (
        <DeadlineSheet
          task={asked.task}
          address={addressOf(asked.task)}
          onClose={() => setAsked(null)}
          onSaved={(before, version) =>
            rescheduled(asked.task, before, version)
          }
        />
      )}
      {asked?.what === "delete" && (
        <DeleteTask
          {...addressOf(asked.task)}
          version={asked.task.version}
          title={asked.task.title}
          canEdit
          onClose={() => setAsked(null)}
          onDeleted={(version) => deleted(asked.task, version)}
        />
      )}
    </div>
  );
}

function SubtaskSheet({
  task,
  address,
  onClose,
  onAdded,
}: {
  task: MenuTask;
  address: Record<string, string>;
  onClose: () => void;
  onAdded: (text: string) => void;
}) {
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title={`Unteraufgabe von „${task.title}“`}
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        for (const [name, value] of Object.entries(address)) {
          form.set(name, value);
        }
        const answer = await addSubtaskAction(null, form).catch(() => null);
        if (answer?.status === "added") onAdded(`„${answer.title}“ angelegt.`);
        else setError(answer?.message ?? NO_ANSWER);
      }}
    >
      <Field
        label="Titel"
        name="title"
        required
        autoComplete="off"
        data-autofocus
      />
    </FormSheet>
  );
}

const DEADLINE: Control = {
  name: "deadline",
  label: "Deadline",
  kind: "moment",
};

/** The way to another deadline without dragging, also with a time. */
function DeadlineSheet({
  task,
  address,
  onClose,
  onSaved,
}: {
  task: MenuTask;
  address: Record<string, string>;
  onClose: () => void;
  /** With the deadline before the change and the version after it. */
  onSaved: (before: TaskDate | null, version: number) => void;
}) {
  const [error, setError] = useState<string>();
  const [opened] = useState(() => dateValues(DEADLINE.name, task.deadline));
  /** What the change is based on: once somebody else was faster, the deadline they set. */
  const base = useRef(opened);
  return (
    <FormSheet
      title={`Termin von „${task.title}“ ändern`}
      submit="Speichern"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        const seen = base.current;
        for (const [name, value] of Object.entries(address)) {
          form.set(name, value);
        }
        form.set("control", DEADLINE.name);
        form.set("base", JSON.stringify(seen));
        const entered = readValues(form, [DEADLINE]);
        const answer = await saveValueAction(null, form).catch(() => null);
        if (answer?.status === "saved") {
          if (changedControls([DEADLINE], entered, seen).length === 0) {
            return onClose();
          }
          const read = toChange([DEADLINE], seen);
          const before =
            seen === opened
              ? task.deadline
              : (read.ok && read.change.deadline) || null;
          return onSaved(before, answer.version);
        }
        if (!answer?.current) return setError(answer?.message ?? NO_ANSWER);
        base.current = answer.current;
        setError(
          `Die Deadline wurde inzwischen geändert (${displayValue(DEADLINE, answer.current) ?? "keine"}). Speichere erneut, wenn deine Eingabe gelten soll.`,
        );
      }}
    >
      <ControlInput control={DEADLINE} values={opened} />
      <p className="text-muted">
        Ohne Uhrzeit gilt der ganze Tag. Ohne Datum hat die Aufgabe keine
        Deadline.
      </p>
    </FormSheet>
  );
}

/** Asks for the deadline of a task without one, like the entry in its menu. */
export function SetDeadline({
  entry,
  task,
  className,
  style,
}: {
  /** See entryOf. */
  entry: string;
  task: MenuTask;
  className: string;
  style?: CSSProperties;
}) {
  const { begin, ask } = useContext(Context)!;
  const schedule = useSchedule();
  return (
    <button
      type="button"
      aria-label={`Termin setzen: ${task.title}`}
      onClick={() => {
        begin(entry);
        if (schedule) schedule.ask(task.id);
        else ask("deadline", task);
      }}
      className={className}
      style={style}
    >
      <Icon name="plus" className="size-3.5" />
      Termin setzen
    </button>
  );
}

const TO_PROJECT = "to-project";
const NOBODY = [{ id: "", name: "Niemand" }];
const LEVELS = {
  status: "Status von",
  assignee: "Zuständig für",
  move: "Verschieben:",
  waitsFor: "Abhängigkeiten von",
} as const;
type Level = keyof typeof LEVELS;

/**
 * The one menu of a task in every view, for whoever may edit it. `moves` are the places
 * within the view it can go to, for a view inside of an ArrangeProvider.
 */
export function TaskItemMenu({
  entry,
  task,
  moves = [],
}: {
  /** See entryOf. */
  entry: string;
  task: MenuTask;
  moves?: MoveChoice[];
}) {
  const menus = useContext(Context);
  if (!menus) throw new Error("outside of TaskMenusProvider");
  const { statuses, people, begin, tell, assign, copy, ask } = menus;
  const watch = useWatch({ kind: "task", id: task.id }, tell);
  const setStatus = useSetStatus();
  const move = useMove();
  const projectMove = useProjectMove();
  const schedule = useSchedule();
  const [level, setLevel] = useState<Level | null>(null);
  const shortId = useShownShortId(task.shortId);

  const { projectId, id: taskId } = task;
  const chosen = [task.assignee ?? ""];
  const found = usePeopleSearch(
    level === "assignee"
      ? {
          scope: { kind: "assignees", at: { projectId, taskId } },
          known: people,
        }
      : null,
    { fixed: NOBODY, chosen },
  );

  const places: MenuItem[] = move
    ? moves.map(({ id, label, disabled }) => ({ id, label, disabled }))
    : [];
  const toProject: MenuItem[] = projectMove?.canMove(entry)
    ? [
        {
          id: TO_PROJECT,
          label: "In ein anderes Projekt verschieben",
          icon: places.length > 0 ? undefined : "move",
          separated: places.length > 0,
        },
      ]
    : [];
  const waitsFor = schedule?.tasks[task.id]?.waitsFor ?? [];
  const blockers: MenuItem[] =
    schedule && level === "waitsFor"
      ? Object.values(schedule.tasks)
          .filter(({ id }) => id !== task.id)
          .map(({ id, title }) => ({
            id,
            label: title,
            checked: waitsFor.includes(id),
            toggle: true,
            group: "Diese Aufgabe wartet auf",
          }))
          .sort((a, b) => Number(b.checked) - Number(a.checked))
      : [];
  const items: MenuItem[] =
    level === "status"
      ? statusesBeside(statuses, task.status)
          .filter(({ active }) => active)
          .map(({ id, ...status }) => ({
            id,
            label: <Status {...status} />,
            text: status.name,
            checked: id === task.status,
          }))
      : level === "assignee"
        ? peopleItems(found, chosen)
        : level === "move"
          ? [...places, ...toProject]
          : level === "waitsFor"
            ? blockers
            : [
                { id: "status", label: "Status", icon: "taskDone", more: true },
                {
                  id: "assignee",
                  label: "Zuständig",
                  icon: "account",
                  more: true,
                },
                {
                  id: "deadline",
                  label: "Termin ändern",
                  icon: "calendar",
                },
                ...(schedule && Object.keys(schedule.tasks).length > 1
                  ? [
                      {
                        id: "waitsFor",
                        label: "Wartet auf",
                        icon: "link" as const,
                        more: true,
                      },
                    ]
                  : []),
                ...(places.length > 0
                  ? [
                      {
                        id: "move",
                        label: "Verschieben",
                        icon: "move" as const,
                        more: true,
                      },
                    ]
                  : toProject),
                {
                  id: "subtask",
                  label: "Unteraufgabe anlegen",
                  icon: "tasks",
                },
                COPY,
                ...(shortId
                  ? [
                      {
                        id: COPY_ID,
                        label: `${shortId} kopieren`,
                        icon: "link" as const,
                      },
                    ]
                  : []),
                {
                  id: "delete",
                  label: "Löschen",
                  icon: "trash",
                  separated: true,
                  danger: true,
                },
              ];

  function select(id: string) {
    if (level === null && id in LEVELS) return setLevel(id as Level);
    begin(entry);
    if (level === null && watch.select(id)) return;
    if (id === TO_PROJECT) return projectMove!.open(entry);
    if (level === "status") {
      if (id !== task.status) setStatus(task.id, task.version, id);
    } else if (level === "assignee") {
      found.note(id);
      if (id !== (task.assignee ?? "")) assign(task, id);
    } else if (level === "move") {
      const { section, after } = moves.find((one) => one.id === id)!;
      move!(task.id, { section, after });
    } else if (level === "waitsFor") {
      schedule!.link?.(task.id, id, !waitsFor.includes(id));
    } else if (id === "deadline" && schedule) schedule.ask(task.id);
    else if (id === COPY.id) copy(task);
    else if (id === COPY_ID) {
      void copyText(shortId!, `${shortId} kopiert`).then((result) =>
        tell(result.tone, result.text),
      );
    } else ask(id as Asked, task);
  }

  return (
    <span data-drag-menu data-task-menu={entry} className="contents">
      <Menu
        label={`${level ? LEVELS[level] : "Aktionen für"} ${task.title}`}
        look="quiet"
        items={level === null ? withWatch(items, watch.items) : items}
        onSelect={select}
        searchable
        lookup={level === "assignee" ? found.lookup : undefined}
        onToggle={(isOpen) => {
          watch.load(isOpen);
          if (!isOpen) setLevel(null);
        }}
      />
    </span>
  );
}
