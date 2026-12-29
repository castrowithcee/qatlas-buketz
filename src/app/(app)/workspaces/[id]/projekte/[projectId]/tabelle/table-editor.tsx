"use client";

import {
  createContext,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import { rowLook } from "@/app/_ui/data-table";
import {
  SaveBar,
  SaveLook,
  RESTORED_TEXT,
  useRestored,
} from "@/app/_ui/save-state";
import { useSaved } from "@/app/_ui/use-save";
import type { Fill } from "../aufgaben/actions";
import { saveKey, type EditedTask } from "../aufgaben/detail/edited-task";
import { isChoice } from "../aufgaben/detail/use-in-place";
import { useTaskValue } from "../aufgaben/detail/use-task-value";
import { FillSheet } from "../aufgaben/fill-sheet";
import {
  canEditAny,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "../aufgaben/place";
import {
  controlsOf,
  displayValue,
  isEmpty,
  valuesOf,
  valuesOfControl,
  type Control,
} from "../aufgaben/values";
import type { ViewSource } from "../aufgaben/view-options";
import { CellEditor } from "./cell-editor";
import { Empty, PersonName, type TableTask } from "./cells";
import { useCellKeys } from "./use-cell-keys";

/** One cell as the person saw it when they opened it. */
export type OpenCell = {
  /** Of the cell, as in `data-cell`. */
  id: string;
  title: string;
  task: EditedTask;
  control: Control;
};

const valueKey = ({ task, control }: OpenCell) => saveKey(task, control.name);

type Editing = {
  /** What the row of a task offers to edit. */
  editedRow: (task: TableTask) => { task: EditedTask; controls: Control[] };
  openId: string | undefined;
  open: (cell: OpenCell) => void;
};
const EditingContext = createContext<Editing | null>(null);
const RowContext = createContext<
  | (ReturnType<Editing["editedRow"]> & {
      title: string;
      /** Of the row, the first part of the id of its cells. */
      row: string;
    })
  | null
>(null);

const CONTROLS: Record<string, string> = {
  status: "status",
  zustaendig: "assignee",
  prioritaet: "priority",
  typ: "type",
  etikett: "labels",
  termin: "planned",
  deadline: "deadline",
};
const controlName = (column: string) =>
  CONTROLS[column] ?? column.replace(/^feld\./, "field.");

/**
 * Holds the table and what is entered in it. The open input and the messages lie above the rows: a
 * change can move a task to another group or out of the view, and nothing entered goes with it.
 */
export function TableEditor({
  place,
  source,
  children,
}: {
  place: TaskPlace;
  source: ViewSource;
  children: ReactNode;
}) {
  const changeable = canEditAny(place);
  const region = useRef<HTMLDivElement>(null);
  const keys = useCellKeys(region);
  const [cell, setCell] = useState<OpenCell | null>(null);
  // Every cell that was opened, because its input can still wait to be saved.
  const [opened, setOpened] = useState<OpenCell[]>([]);
  const openId = cell?.id;
  // The status of a cell that empty required fields keep from the task.
  const [filling, setFilling] = useState<{ cell: string; fill: Fill } | null>(
    null,
  );
  const [completed, setCompleted] = useState("");
  const hintId = useId();
  function askFor(id: string, fill: Fill) {
    setCell(null);
    setCompleted("");
    setFilling({ cell: id, fill });
  }
  function closeFill() {
    const id = filling!.cell;
    setFilling(null);
    // After the sheet has put the focus back to where it was.
    setTimeout(() => keys.focus(id));
  }

  const editing = useMemo<Editing>(
    () => ({
      openId,
      open(next) {
        // At once, because phones open the keyboard only while the tap is handled.
        flushSync(() => {
          setCell(next);
          // One per value: a task can have several rows.
          setOpened((all) => [
            ...all.filter((one) => valueKey(one) !== valueKey(next)),
            next,
          ]);
        });
      },
      editedRow(task) {
        const { members: known, fieldIds } = projectOf(place, task);
        const named = [
          task.assignee,
          ...Object.values(task.customFields).flat(),
        ];
        const form = {
          ...source,
          task: { ...task, description: "" },
          people: [
            ...known,
            // Somebody who is no member any more is only offered while chosen.
            ...source.people
              .filter(
                ({ id }) =>
                  named.includes(id) && !known.some((one) => one.id === id),
              )
              .map((person) => ({ ...person, assignable: false })),
          ],
          fields: source.fields
            .filter(({ fieldId }) => fieldIds?.includes(fieldId) ?? true)
            .map((field) => ({ ...field, defaultValue: null })),
        };
        const controls = controlsOf(form);
        return {
          controls,
          task: {
            accountId: source.me,
            workspaceId: place.workspaceId,
            projectId: projectIdOf(place, task),
            taskId: task.id,
            version: task.version,
            values: valuesOf(form, controls),
          },
        };
      },
    }),
    [openId, source, place],
  );

  return (
    <EditingContext value={editing}>
      <div className="sticky top-0 z-10 flex max-h-[40dvh] flex-col gap-2 overflow-y-auto">
        <p
          role="status"
          className={
            completed
              ? "border-control bg-bg rounded-box border p-2 text-sm break-words"
              : "sr-only"
          }
        >
          {completed}
        </p>
        {opened.map((one) => (
          <Unsaved
            key={valueKey(one)}
            cell={one}
            isOpen={one.id === openId}
            onOpen={() => editing.open(one)}
            onFocus={() => keys.focus(one.id)}
            onIncomplete={(fill) => askFor(one.id, fill)}
          />
        ))}
      </div>
      <p id={hintId} className="sr-only">
        {changeable
          ? "Pfeiltasten wechseln die Zelle, Eingabe öffnet und speichert, Escape verwirft."
          : "Pfeiltasten wechseln die Zelle."}
      </p>
      {/* Before the table, so that there is always something for Tab to go on to. */}
      {cell && (
        <CellEditor
          key={cell.id}
          cell={cell}
          statuses={source.statuses}
          anchor={() =>
            region.current?.querySelector<HTMLElement>(
              `[data-cell="${CSS.escape(cell.id)}"]`,
            )
          }
          onIncomplete={(fill) => askFor(cell.id, fill)}
          onClose={(leave) => {
            // At once, so that the cell can take the focus.
            flushSync(() =>
              setCell((now) => (now?.id === cell.id ? null : now)),
            );
            if (leave === "cell") keys.focus(cell.id);
            else if (leave) keys.step(cell.id, leave === "next" ? 1 : -1);
          }}
        />
      )}
      <div
        ref={region}
        role="region"
        aria-label="Aufgabentabelle"
        aria-describedby={hintId}
        tabIndex={0}
        // It reaches into the margin, where the handles are.
        className="@container relative min-w-0 focus-visible:-outline-offset-2 md:-ml-6 md:overflow-x-auto"
        {...keys.region}
      >
        {children}
      </div>
      {filling && (
        <FillSheet
          fill={filling.fill}
          onClose={closeFill}
          onDone={(notice) => {
            setCompleted(
              notice ? `„Status“ von „${filling.fill.title}“: ${notice}` : "",
            );
            closeFill();
          }}
        />
      )}
    </EditingContext>
  );
}

/**
 * What was entered in a cell that is closed and is not saved, wherever its task is now, and what can
 * be done about it.
 */
function Unsaved({
  cell: { title, task, control },
  isOpen,
  onOpen,
  onFocus,
  onIncomplete,
}: {
  cell: OpenCell;
  isOpen: boolean;
  onOpen: () => void;
  /** The buttons go away with what they do; the focus goes to the cell. */
  onFocus: () => void;
  onIncomplete: (fill: Fill) => void;
}) {
  const value = useTaskValue(task, control, true, onIncomplete);
  const name = `„${control.label}“ von „${title}“`;
  const { restored } = useRestored(
    value.state === "failed",
    value.state === "confirmed",
  );
  const told = [restored && RESTORED_TEXT, value.notice]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <p
        role="status"
        className={
          value.notice
            ? "border-control bg-bg rounded-box border p-2 text-sm break-words"
            : "sr-only"
        }
      >
        {value.state === "confirmed" && told && `${name}: ${told}`}
      </p>
      {value.unsent && !value.sending && !isOpen && (
        <form
          aria-label={name}
          onSubmit={value.form.onSubmit}
          className="border-control bg-bg rounded-box flex flex-col items-start gap-2 border p-2 text-sm"
        >
          <p className="font-semibold break-words">{name}</p>
          <SaveBar {...value.told} trigger={{ current: { focus: onFocus } }} />
          {value.current === undefined && (
            <Button look="quiet" onClick={onOpen}>
              Eingabe öffnen
            </Button>
          )}
        </form>
      )}
    </>
  );
}

/** The row of a task whose cells can be edited. */
export function EditedRow({
  row: id,
  task,
  draggable,
  children,
}: {
  row: string;
  task: TableTask;
  /** Whether it can be dragged to another project. */
  draggable: boolean;
  children: ReactNode;
}) {
  const { editedRow } = useContext(EditingContext)!;
  const row = useMemo(
    () => ({ ...editedRow(task), title: task.title, row: id }),
    [editedRow, task, id],
  );
  return (
    <RowContext value={row}>
      <tr
        role="row"
        data-drag-item={draggable ? id : undefined}
        className={rowLook}
      >
        {children}
      </tr>
    </RowContext>
  );
}

const NO_CONTROL: Control = { name: "agent", label: "Agent", kind: "choice" };

/** A cell that opens its input. `children` is the value the page was rendered with. */
export function EditedCell({
  column,
  children,
}: {
  column: string;
  children: ReactNode;
}) {
  const { openId, open } = useContext(EditingContext)!;
  const { task, controls, title, row } = useContext(RowContext)!;
  // Only the agent can be without an input: nothing to choose and nothing entered.
  const found = controls.find(({ name }) => name === controlName(column));
  const control = found ?? NO_CONTROL;
  const rendered = valuesOfControl(control, task.values);
  const saved = useSaved({
    key: saveKey(task, control.name),
    value: rendered,
    version: task.version,
  });
  const id = `${row}:${column}`;
  // While it is open, only what is on its way: the input itself shows the rest.
  const shown = openId === id && !saved.sending ? saved.confirmed : saved.value;
  const person =
    control.name === "assignee" || control.field?.type === "person"
      ? control.choices?.find((one) => one.id === shown[control.name]?.[0])
      : undefined;
  if (!found) {
    return (
      <div
        data-cell={id}
        tabIndex={-1}
        className="flex min-h-8 items-center focus-visible:-outline-offset-2"
      >
        {children}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-cell={id}
      title={`${control.label} ändern`}
      {...(isChoice(control) && {
        "aria-haspopup": "listbox",
        "aria-expanded": openId === id,
      })}
      onClick={() =>
        open({
          id,
          title,
          control,
          task: {
            ...task,
            values: { ...task.values, ...saved.confirmed },
          },
        })
      }
      className="hover:bg-active aria-expanded:bg-active rounded-control min-h-target -mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-1 px-1.5 text-left focus-visible:-outline-offset-2"
    >
      <span className="min-w-0 break-words">
        {shown === rendered ? (
          children
        ) : isEmpty(control, shown) ? (
          <Empty />
        ) : person ? (
          <PersonName {...person} />
        ) : (
          displayValue(control, shown)
        )}
      </span>
      {saved.state && openId !== id && (
        <SaveLook state={saved.state} compact="always" />
      )}
    </button>
  );
}
