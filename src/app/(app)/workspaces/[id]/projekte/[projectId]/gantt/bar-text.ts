import type { TaskDate } from "@/lib/tasks/rules";
import type { ScheduleDates } from "@/lib/tasks/schedule";
import { shortDate } from "../aufgaben/values";

/** The days of a bar in few words. */
export function barText(
  { planned, deadline, milestone }: ScheduleDates & { milestone: boolean },
  timeZone: string,
): string {
  const day = (value: TaskDate) => shortDate(value, new Date(), timeZone);
  const end = deadline ? day(deadline) : "";
  return planned && !milestone && day(planned) !== end
    ? `${day(planned)} bis ${end}`
    : end;
}
