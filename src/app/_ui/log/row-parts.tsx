import { Avatar } from "../actor";
import { Icon } from "../icons";
import type { LogRow } from "./log";

const headings = [undefined, "numeric" as const].map(
  (year) =>
    new Intl.DateTimeFormat("de-DE", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year,
      timeZone: "UTC",
    }),
);

/** How a calendar day is named, seen from `today`. */
export function dayName(day: string, today: string): string {
  const age = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`);
  if (age === 0) return "Heute";
  if (age === 86_400_000) return "Gestern";
  return headings[day.slice(0, 4) === today.slice(0, 4) ? 0 : 1]!.format(
    new Date(`${day}T00:00:00Z`),
  );
}

/** Who acted, as a sign before the sentence. */
export function LogSign({ avatar }: { avatar: LogRow["avatar"] }) {
  const { kind, name, id } = avatar;
  return kind === "system" ? (
    <span
      aria-hidden="true"
      className="bg-accent-soft text-accent inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-[0.4375rem]"
    >
      <Icon name="settings" className="size-3.5" />
    </span>
  ) : (
    <Avatar name={name} id={id} agent={kind === "agent"} />
  );
}
