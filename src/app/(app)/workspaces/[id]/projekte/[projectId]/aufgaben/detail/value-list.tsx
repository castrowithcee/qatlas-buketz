"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { DragArea } from "@/app/_ui/drag";
import { taskKey, useUnsent, type Unsent } from "@/app/_ui/use-save";
import { TimeZones } from "../control-input";
import { isEmpty, type Control } from "../values";
import type { EditedTask } from "./edited-task";
import { ListSheet, type ManagedList } from "../../../../kataloge/list-sheet";
import { FieldMenu, type FieldTargetProject } from "./field-menu";
import {
  addValue,
  FieldSheet,
  FieldTools,
  moveField,
  type FieldSetting,
  type FieldSettings,
  type FieldSheetKind,
} from "./field-tools";
import { useFieldDeletion } from "../../../../felder/delete-field";
import { ListTools } from "./list-tools";
import { LostInput } from "./lost-input";
import { isChoice } from "./use-in-place";
import { ValueForm } from "./value-form";
import type { StatusEntry } from "./value-text";

/**
 * The values of a task, each saved on its own. Empty ones are offered below "Feld". A field
 * that others archive or take out of the project stays in its place while something entered in it is
 * not saved.
 */
export function ValueList({
  task,
  controls,
  statuses,
  timeZones,
  late,
  adding = [],
  settings,
  lists = {},
}: {
  task: EditedTask;
  /** The archived ones only show such an input. */
  controls: Control[];
  statuses: StatusEntry[];
  timeZones: string[];
  late?: string;
  /** The projects whose fields the actor manages. */
  adding?: FieldTargetProject[];
  /** What the actor may do with the fields of one's own. */
  settings?: FieldSettings;
  /** The lists of status and type that the actor may change, by the name of the control. */
  lists?: Partial<Record<string, ManagedList>>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [latest, setLatest] = useState(controls);
  const [known, setKnown] = useState(controls);
  if (latest !== controls) {
    setLatest(controls);
    setKnown(withVanished(controls, known));
  }
  const open = controls.filter(({ archived }) => !archived);
  const filled = open.filter((control) => !isEmpty(control, task.values));
  // One that was emptied stays, so that it does not vanish under the hand.
  const [seen, setSeen] = useState<string[]>([]);
  const appeared = filled.filter(({ name }) => !seen.includes(name));
  if (appeared.length > 0) {
    setSeen([...seen, ...appeared.map(({ name }) => name)]);
  }
  const prefix = taskKey(task.accountId, task.projectId, task.taskId);
  const unsent = useUnsent(prefix);
  const isUnsent = ({ name }: Control) =>
    unsent.some((input) => input.name === name);
  const lost = unsent.filter(
    ({ name }) =>
      name.startsWith("field.") && !open.some((entry) => entry.name === name),
  );
  const collapsed = open.filter(
    (control) =>
      !control.missing &&
      !control.alwaysShown &&
      !seen.includes(control.name) &&
      !isUnsent(control),
  );
  // A field that was just added comes with the answer of the server, and opens then.
  const [added, setAdded] = useState<string>();
  const arrived = open.some(({ name }) => name === added) ? added : undefined;
  if (arrived && !seen.includes(arrived)) setSeen([...seen, arrived]);
  function openControl(name: string) {
    list.current
      ?.querySelector<HTMLElement>(`[data-control="${name}"] button`)
      ?.click();
  }
  useEffect(() => {
    // Not inside the effect: the input renders at once, which React refuses there.
    if (arrived) queueMicrotask(() => openControl(arrived));
  }, [arrived]);
  function fill(name: string) {
    // At once, so that it can open while the tap is handled.
    flushSync(() => setSeen([...seen, name]));
    openControl(name);
  }
  const deletion = useFieldDeletion(task.workspaceId);
  const [sheet, setSheet] = useState<{
    name: string;
    kind: FieldSheetKind;
  }>();
  const [openList, setOpenList] = useState<{ name: string; adding: boolean }>();
  const fieldOf = (name: string): FieldSetting | undefined =>
    settings?.fields[name];
  /** The shown fields that the project of the page can put in another order. */
  const movable = open
    .filter(
      (control) =>
        !collapsed.includes(control) && fieldOf(control.name)?.binding,
    )
    .map(({ name }) => name);
  /** Moves one behind another of the shown ones, to the front of them with null. */
  function move(name: string, after: string | null) {
    const binding = fieldOf(name)!.binding!;
    const order = settings!.order.filter((id) => id !== binding.id);
    let behind: string | null;
    if (after !== null) behind = fieldOf(after)!.binding!.id;
    else {
      const first = movable.find((other) => other !== name)!;
      behind = order[order.indexOf(fieldOf(first)!.binding!.id) - 1] ?? null;
    }
    void moveField(settings!.projectId, binding, behind);
  }
  const tools = (control: Control) => {
    const field = fieldOf(control.name);
    if (!field || collapsed.includes(control)) return null;
    const at = movable.indexOf(control.name);
    return (
      <FieldTools
        workspaceId={task.workspaceId}
        settings={settings!}
        field={field}
        onDelete={() => deletion.remove(field)}
        draggable={at >= 0 && movable.length > 1}
        up={
          at > 0 ? () => move(control.name, movable[at - 2] ?? null) : undefined
        }
        down={
          at >= 0 && at < movable.length - 1
            ? () => move(control.name, movable[at + 1]!)
            : undefined
        }
        onSheet={(kind) => setSheet({ name: control.name, kind })}
      />
    );
  };
  const manage = (control: Control) => {
    const field = fieldOf(control.name);
    if (!field?.define || !isChoice(control) || control.people) return;
    return {
      taken: field.options.map(({ name }) => name),
      create: (name: string) => addValue(task.workspaceId, field, name),
      edit: () => setSheet({ name: control.name, kind: "values" }),
    };
  };
  const lostField = (input: Unsent) => (
    <LostInput
      key={input.name}
      controls={known}
      inputs={[input]}
      prefix={prefix}
    >
      Dieses Feld wurde archiviert oder aus dem Projekt entfernt. Deine Eingabe
      ist nicht gespeichert. Kopiere sie, wenn du sie noch brauchst.
    </LostInput>
  );
  function row(control: Control) {
    if (!open.includes(control)) {
      return lost.filter(({ name }) => name === control.name).map(lostField);
    }
    const form = (
      <ValueForm
        task={task}
        control={control}
        statuses={statuses}
        late={late}
        collapsed={collapsed.includes(control)}
        manage={manage(control)}
      />
    );
    const choices = lists[control.name];
    if (choices && !collapsed.includes(control)) {
      return (
        <div key={control.name} className="group/row flex min-w-0 items-start">
          <div className="min-w-0 flex-1">{form}</div>
          <ListTools
            label={control.label}
            list={choices}
            onOpen={(adding) => setOpenList({ name: control.name, adding })}
          />
        </div>
      );
    }
    if (!control.field) return <Fragment key={control.name}>{form}</Fragment>;
    return (
      <div
        key={control.name}
        data-drag-item={
          movable.length > 1 && movable.includes(control.name)
            ? control.name
            : undefined
        }
        className="group/row flex min-w-0 items-start"
      >
        <div className="min-w-0 flex-1">{form}</div>
        {tools(control)}
      </div>
    );
  }
  const shownSheet = sheet && fieldOf(sheet.name);
  const shownList = openList && lists[openList.name];
  return (
    <div ref={list} className="flex flex-col">
      <TimeZones names={timeZones} />
      {known.filter((control) => !control.field).map(row)}
      <DragArea onDrop={({ item, after }) => move(item, after)}>
        <div data-drag-list="fields" className="flex flex-col">
          {known.filter((control) => control.field).map(row)}
        </div>
      </DragArea>
      {/* After a reload nothing names a field that left the project. */}
      {lost
        .filter(({ name }) => !known.some((entry) => entry.name === name))
        .map(lostField)}
      <FieldMenu
        taskId={task.taskId}
        projectId={task.projectId}
        empty={collapsed}
        projects={adding}
        onFill={fill}
        onAdded={setAdded}
      />
      {shownSheet && (
        <FieldSheet
          kind={sheet.kind}
          workspaceId={task.workspaceId}
          settings={settings!}
          field={shownSheet}
          onClose={() => setSheet(undefined)}
        />
      )}
      {shownList && (
        <ListSheet
          workspaceId={task.workspaceId}
          list={shownList}
          taskId={task.taskId}
          startAdding={openList.adding}
          onClose={() => setOpenList(undefined)}
        />
      )}
      {deletion.sheet}
    </div>
  );
}

/** The current controls, with those of before that are gone behind their former neighbour. */
function withVanished(controls: Control[], before: Control[]): Control[] {
  const all = [...controls];
  before.forEach(({ name }, index) => {
    if (controls.some((control) => control.name === name)) return;
    const neighbour = before[index - 1]?.name;
    const at = all.findIndex((control) => control.name === neighbour);
    all.splice(at + 1, 0, before[index]!);
  });
  return all;
}
