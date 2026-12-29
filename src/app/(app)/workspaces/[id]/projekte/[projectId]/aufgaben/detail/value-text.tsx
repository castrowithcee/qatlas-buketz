import type { ReactNode } from "react";
import type { CatalogEntry } from "@/lib/catalogs";
import { Avatar } from "@/app/_ui/actor";
import { Chip } from "@/app/_ui/chip";
import { Status, statusLook } from "@/app/_ui/status";
import {
  displayValue,
  PRIORITY_TONES,
  type Control,
  type Values,
} from "../values";

export type StatusEntry = Pick<
  CatalogEntry,
  "id" | "active" | "category" | "color"
>;

/** One option of a choice, in the menu and as the value. */
export function ChoiceText({
  control,
  choice: { id, name },
  statuses,
}: {
  control: Control;
  choice: { id: string; name: string };
  statuses: StatusEntry[];
}): ReactNode {
  if (control.agents) {
    const entry = control.agents.find((one) => one.id === id);
    if (!entry) return name;
    return (
      <span className="inline-flex max-w-full items-center gap-2 align-top">
        <Avatar name="" agent />
        <span className="min-w-0 wrap-anywhere">
          {entry.agent}{" "}
          <span className="text-muted text-xs">
            {entry.workspace ? "des Workspace" : `für ${entry.person}`}
          </span>
        </span>
      </span>
    );
  }
  if (control.name === "status") {
    const look = statusLook(statuses, id);
    return look ? <Status name={name} {...look} /> : name;
  }
  if (control.name === "assignee" || control.field?.type === "person") {
    return (
      <span className="inline-flex max-w-full items-center gap-2 align-top">
        <Avatar name={name} id={id} />
        <span className="min-w-0 wrap-anywhere">{name}</span>
      </span>
    );
  }
  if (control.name === "priority") {
    const tone = PRIORITY_TONES[id as keyof typeof PRIORITY_TONES];
    return <Chip tone={tone}>{name}</Chip>;
  }
  return name;
}

/** The value of a control as its line shows it. */
export function ValueText({
  control,
  values,
  statuses,
  late,
}: {
  control: Control;
  values: Values;
  statuses: StatusEntry[];
  /** The deadline as shown while it is overdue. */
  late?: string;
}): ReactNode {
  const text = displayValue(control, values);
  if (!text) {
    return control.missing ? (
      <Chip tone="notice">Fehlt</Chip>
    ) : (
      <span className="text-muted">{control.agents ? "Keiner" : "Leer"}</span>
    );
  }
  if (control.name === "deadline" && text === late) {
    return (
      <span className="text-negative font-medium">{`${text}, überfällig`}</span>
    );
  }
  const id = values[control.name]?.[0];
  const choice =
    control.kind === "choice" &&
    (control.choices?.find((entry) => entry.id === id) ??
      (id && control.people && { id, name: text }));
  return choice ? (
    <ChoiceText control={control} choice={choice} statuses={statuses} />
  ) : (
    text
  );
}
