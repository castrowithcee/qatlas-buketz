"use client";

import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { SaveLook } from "@/app/_ui/save-state";
import { useSaved } from "@/app/_ui/use-save";
import type { Fill } from "../aufgaben/actions";
import { saveKey, type EditedTask } from "../aufgaben/detail/edited-task";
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
import { Empty, type TableTask } from "./cells";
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
          />
        ))}
      </div>
      <p className="text-muted text-sm">
        {changeable && "Wähle einen Wert, um ihn zu ändern. "}
        <span className="max-md:hidden">
          {changeable
            ? "Pfeiltasten wechseln die Zelle, Eingabe öffnet und bestätigt, Escape bricht ab."
            : "Pfeiltasten wechseln die Zelle."}
        </span>
      </p>
      <div
        ref={region}
        role="region"
        aria-label="Aufgabentabelle"
        tabIndex={0}
        className="border-line rounded-box @container relative min-w-0 overflow-x-auto border"
        {...keys.region}
      >
        {children}
      </div>
      {cell && (
        <CellEditor
          key={cell.id}
          cell={cell}
          anchor={() =>
            region.current?.querySelector(`[data-cell="${cell.id}"]`)
          }
          onIncomplete={(fill) => {
            setCell(null);
            setCompleted("");
            setFilling({ cell: cell.id, fill });
          }}
          onClose={(done) => {
            setCell((now) => (now?.id === cell.id ? null : now));
            if (done) keys.focus(cell.id);
          }}
        />
      )}
      {filling && (
        <FillSheet
          fill={filling.fill}
          onClose={closeFill}
          onDone={(notice) => {
            setCompleted(
              `„Status“ von „${filling.fill.title}“: Vom Server bestätigt. ${notice ?? ""}`,
            );
            closeFill();
          }}
        />
      )}
    </EditingContext>
  );
}

/** What was entered in a cell that is closed and is not saved, wherever its task is now. */
function Unsaved({
  cell: { title, task, control },
  isOpen,
  onOpen,
}: {
  cell: OpenCell;
  isOpen: boolean;
  onOpen: () => void;
}) {
  const saved = useSaved({
    key: saveKey(task, control.name),
    value: valuesOfControl(control, task.values),
    version: task.version,
    pinned: true,
  });
  const name = `„${control.label}“ von „${title}“`;
  return (
    <>
      <p
        role="status"
        className={
          saved.notice
            ? "border-control bg-bg rounded-box border p-2 text-sm break-words"
            : "sr-only"
        }
      >
        {saved.state === "confirmed" &&
          `${name}: Vom Server bestätigt. ${saved.notice ?? ""}`}
      </p>
      {saved.unsent && !saved.sending && !isOpen && (
        <div className="border-control bg-bg rounded-box flex flex-col items-start gap-2 border p-2">
          <Notice tone={saved.state === "failed" ? "error" : "info"}>
            {`${name}: ${saved.message ?? "Deine Eingabe ist noch nicht gespeichert."}`}
          </Notice>
          <Button onClick={onOpen}>Eingabe öffnen</Button>
        </div>
      )}
    </>
  );
}

/** The row of a task whose cells can be edited. */
export function EditedRow({
  row: id,
  task,
  draggable,
  className,
  children,
}: {
  row: string;
  task: TableTask;
  /** Whether it can be dragged to another project. */
  draggable: boolean;
  className: string;
  children: ReactNode;
}) {
  const { editedRow } = useContext(EditingContext)!;
  const row = useMemo(
    () => ({ ...editedRow(task), title: task.title, row: id }),
    [editedRow, task, id],
  );
  return (
    <RowContext value={row}>
      <tr data-drag-item={draggable ? id : undefined} className={className}>
        {children}
      </tr>
    </RowContext>
  );
}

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
  const control = controls.find(({ name }) => name === controlName(column))!;
  const rendered = valuesOfControl(control, task.values);
  const saved = useSaved({
    key: saveKey(task, control.name),
    value: rendered,
    version: task.version,
  });
  const id = `${row}:${column}`;
  // While it is open, only what is on its way: the input itself shows the rest.
  const shown = openId === id && !saved.sending ? saved.confirmed : saved.value;
  return (
    <button
      type="button"
      data-cell={id}
      title={`${control.label} ändern`}
      aria-haspopup="dialog"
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
      className="hover:bg-active rounded-control min-h-target flex w-full flex-col items-start justify-center text-left"
    >
      <span>
        {shown === rendered ? (
          children
        ) : isEmpty(control, shown) ? (
          <Empty />
        ) : (
          displayValue(control, shown)
        )}
      </span>
      {saved.state && openId !== id && <SaveLook state={saved.state} compact />}
    </button>
  );
}
