"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Menu } from "@/app/_ui/menu";
import { taskKey, useUnsent, type Unsent } from "@/app/_ui/use-save";
import { TimeZones } from "../control-input";
import { isEmpty, type Control } from "../values";
import type { EditedTask } from "./edited-task";
import { LostInput } from "./lost-input";
import { ValueForm } from "./value-form";
import type { StatusEntry } from "./value-text";

/**
 * The values of a task, each saved on its own. Empty ones are offered below "Hinzufügen". A field
 * that others archive or take out of the project stays in its place while something entered in it is
 * not saved.
 */
export function ValueList({
  task,
  controls,
  statuses,
  timeZones,
  late,
}: {
  task: EditedTask;
  /** The archived ones only show such an input. */
  controls: Control[];
  statuses: StatusEntry[];
  timeZones: string[];
  late?: string;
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
      !control.missing && !seen.includes(control.name) && !isUnsent(control),
  );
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
  return (
    <div ref={list} className="flex flex-col">
      <TimeZones names={timeZones} />
      {known.map((control) =>
        open.includes(control) ? (
          <ValueForm
            key={control.name}
            task={task}
            control={control}
            statuses={statuses}
            late={late}
            collapsed={collapsed.includes(control)}
          />
        ) : (
          lost.filter(({ name }) => name === control.name).map(lostField)
        ),
      )}
      {/* After a reload nothing names a field that left the project. */}
      {lost
        .filter(({ name }) => !known.some((entry) => entry.name === name))
        .map(lostField)}
      {collapsed.length > 0 && (
        <div className="noscript:hidden">
          <Menu
            label="Angabe hinzufügen"
            look="quiet"
            icon="plus"
            className="-ml-2 px-2"
            items={collapsed.map(({ name, label }) => ({ id: name, label }))}
            onSelect={(name) => {
              // At once, so that it can open while the tap is handled.
              flushSync(() => setSeen([...seen, name]));
              list.current
                ?.querySelector<HTMLElement>(`[data-control="${name}"] button`)
                ?.click();
            }}
          >
            Hinzufügen
          </Menu>
        </div>
      )}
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
