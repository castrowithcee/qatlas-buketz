import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import { dateTimeFormat } from "@/i18n/formats";
import { SOURCE_LOCALE } from "@/i18n/locales";
import { Actor, type ShownActor } from "./actor";

/** Of a page, or of a board, where it can be a guest. */
type Change = { on: string; at: string | null; by: ShownActor | null };

const inUtc = (dateStyle: "long" | "medium") =>
  dateTimeFormat(SOURCE_LOCALE, { dateStyle, timeZone: "UTC" });
const day = inUtc("long");
const shortDay = inUtc("medium");
const moment = dateTimeFormat(SOURCE_LOCALE, {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});
const shortMoment = dateTimeFormat(SOURCE_LOCALE, {
  dateStyle: "medium",
  timeZone: DEFAULT_TIME_ZONE,
});
const dateOf = (on: string) => new Date(`${on}T00:00:00Z`);

/** Who changed a page last, and when. */
export function LastChange({ on, at, by }: Change) {
  const when = at ? moment.format(new Date(at)) : day.format(dateOf(on));
  return (
    <p className="text-muted text-sm">
      {by ? (
        <Actor actor={by} suffix={`, zuletzt bearbeitet am ${when}`} />
      ) : (
        `Zuletzt bearbeitet am ${when}`
      )}
    </p>
  );
}

export const lastChangeDay = ({ on, at }: Change) =>
  at ? shortMoment.format(new Date(at)) : shortDay.format(dateOf(on));

/** The same for a column that says what it is. */
export function ShortLastChange(change: Change) {
  const { by } = change;
  const when = lastChangeDay(change);
  return by ? <Actor actor={by} suffix={`, ${when}`} /> : when;
}
