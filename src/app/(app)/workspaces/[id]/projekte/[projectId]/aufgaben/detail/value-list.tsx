"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Menu } from "@/app/_ui/menu";
import { useUnsentKeys } from "@/app/_ui/use-save";
import { TimeZones } from "../control-input";
import { isEmpty, type Control } from "../values";
import { saveKey, type EditedTask } from "./edited-task";
import { ValueForm } from "./value-form";

/** The values of a task, each saved on its own. Empty ones are offered below "Hinzufügen". */
export function ValueList({
  task,
  controls,
  timeZones,
}: {
  task: EditedTask;
  controls: Control[];
  timeZones: string[];
}) {
  const list = useRef<HTMLDivElement>(null);
  const filled = controls.filter((control) => !isEmpty(control, task.values));
  // One that was emptied stays, so that it does not vanish under the hand.
  const [seen, setSeen] = useState(() => filled.map(({ name }) => name));
  const unsent = useUnsentKeys(controls.map(({ name }) => saveKey(task, name)));
  const collapsed = controls.filter(
    (control) =>
      !control.missing &&
      !filled.includes(control) &&
      !seen.includes(control.name) &&
      !unsent.includes(saveKey(task, control.name)),
  );
  return (
    <div ref={list} className="flex flex-col gap-4">
      <TimeZones names={timeZones} />
      {controls.map((control) => (
        <ValueForm
          key={control.name}
          task={task}
          control={control}
          collapsed={collapsed.includes(control)}
        />
      ))}
      {collapsed.length > 0 && (
        <div className="noscript:hidden">
          <Menu
            label="Angabe hinzufügen"
            items={collapsed.map(({ name, label }) => ({ id: name, label }))}
            onSelect={(name) => {
              // At once, because phones open the keyboard only while the tap is handled.
              flushSync(() => setSeen([...seen, name]));
              list.current
                ?.querySelector<HTMLElement>(
                  `[data-control="${name}"] :is(input:not([type="hidden"]), select, textarea)`,
                )
                ?.focus();
            }}
          >
            Hinzufügen
          </Menu>
        </div>
      )}
    </div>
  );
}
