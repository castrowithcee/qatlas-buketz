import { useRef, useState } from "react";
import { FormSheet } from "@/app/_ui/form-sheet";
import { ruleName } from "@/app/_ui/view-menus";
import type { ScheduleDates, ScheduleOptions } from "@/lib/tasks/schedule";
import { ControlInput } from "./control-input";
import type { ScheduleTask } from "./schedule-context";
import type { ScheduleAnswer } from "./schedule-actions";
import {
  changedControls,
  dateValues,
  displayValue,
  readValues,
  toChange,
  type Control,
} from "./values";

const BEGIN: Control = { name: "planned", label: "Beginn", kind: "moment" };
const DEADLINE: Control = {
  name: "deadline",
  label: "Deadline",
  kind: "moment",
};

const valuesOf = ({ planned, deadline }: ScheduleDates) => ({
  ...dateValues(BEGIN.name, planned),
  ...dateValues(DEADLINE.name, deadline),
});
const lowered = (text: string) => text[0]!.toLowerCase() + text.slice(1);

/** The dates of a task in a Gantt chart, without dragging and also with a time. */
export function DatesSheet({
  task,
  options: { rule, skipWeekends },
  onSave,
  onClose,
}: {
  task: ScheduleTask;
  options: ScheduleOptions;
  onSave: (
    change: Partial<ScheduleDates> & { version: number },
  ) => Promise<ScheduleAnswer>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  const [opened] = useState(() => valuesOf(task));
  const version = useRef(task.version);
  const controls = task.milestone ? [DEADLINE] : [BEGIN, DEADLINE];
  return (
    <FormSheet
      title={`Termin von „${task.title}“ ändern`}
      submit="Speichern"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        const entered = readValues(form, controls);
        const changed = changedControls(controls, entered, opened);
        if (changed.length === 0) return onClose();
        const read = toChange(changed, entered);
        if (!read.ok) {
          return setError(
            `${read.control.label}: Das ist kein gültiger Termin. Prüfe Datum, Uhrzeit und Zeitzone.`,
          );
        }
        const { planned, deadline } = read.change;
        const answer = await onSave({
          version: version.current,
          ...(planned !== undefined && { planned }),
          ...(deadline !== undefined && { deadline }),
        });
        if (answer.status === "moved") return onClose();
        const { current } = answer;
        if (!current) return setError(answer.message);
        version.current = current.version;
        const now = controls
          .map(
            (control) =>
              `${control.label}: ${displayValue(control, valuesOf(current)) ?? "leer"}`,
          )
          .join(", ");
        setError(
          `Die Aufgabe wurde inzwischen geändert (${now}). Speichere erneut, wenn deine Eingabe gelten soll.`,
        );
      }}
    >
      {controls.map((control) => (
        <ControlInput key={control.name} control={control} values={opened} />
      ))}
      <p className="text-muted">
        {task.milestone
          ? "Ein Meilenstein hat nur diesen einen Termin."
          : "Ohne Beginn zählt nur der Tag der Deadline. Ohne Deadline zeigt das Diagramm keinen Balken."}
        {skipWeekends && " Ein Tag am Wochenende rückt auf den Montag."}
      </p>
      {task.isAwaited && (
        <p className="text-muted">
          {`Abhängige Aufgaben: ${lowered(ruleName(rule))}. Einstellbar unter „Anzeige“.`}
        </p>
      )}
    </FormSheet>
  );
}
