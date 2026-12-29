import { useState } from "react";
import { DatePeriod } from "@/app/_ui/date-field";
import { FormSheet } from "@/app/_ui/form-sheet";
import type { ProjectPeriod } from "./actions";
import { changePeriod } from "./period-request";
import type { ProjectRow } from "./project-actions";

const german = (date: string | null) =>
  date ? date.split("-").reverse().join(".") : "leer";

/** When a project begins and ends, without dragging. */
export function PeriodSheet({
  project,
  onClose,
}: {
  project: ProjectRow;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  const [seen, setSeen] = useState<ProjectPeriod & { version: number }>(
    project,
  );
  return (
    <FormSheet
      title={`Zeitraum von „${project.name}“ ändern`}
      submit="Speichern"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        const read = (name: string) => String(form.get(name) ?? "") || null;
        const startDate = read("startDate");
        const targetDate = read("targetDate");
        const { version, ...before } = seen;
        // Only what was changed here, so that it takes nothing else back.
        const period = {
          ...(startDate !== project.startDate && { startDate }),
          ...(targetDate !== project.targetDate && { targetDate }),
        };
        if (Object.keys(period).length === 0) return onClose();
        const answer = await changePeriod(
          { id: project.id, version },
          before,
          period,
        );
        if (answer.status === "changed") return onClose();
        const { current, message } = answer;
        if (!current) return setError(message);
        setSeen(current);
        setError(
          `Das Projekt wurde inzwischen geändert (Beginn: ${german(current.startDate)}, Zieltermin: ${german(current.targetDate)}). Speichere erneut, wenn deine Eingabe gelten soll.`,
        );
      }}
    >
      <DatePeriod
        from={{
          label: "Beginn",
          name: "startDate",
          defaultValue: project.startDate ?? "",
        }}
        to={{
          label: "Zieltermin",
          name: "targetDate",
          defaultValue: project.targetDate ?? "",
        }}
      />
      <p className="text-muted">
        Ohne Beginn zählt nur der Tag des Zieltermins. Ohne Zieltermin zeigt das
        Gantt keinen Balken.
      </p>
    </FormSheet>
  );
}
