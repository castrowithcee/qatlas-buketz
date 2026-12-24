import { getTimeZone } from "@/lib/accounts/time-zone";
import type { Actor } from "@/lib/auth/actor";
import {
  getInspectionSettings,
  inspectionDenied,
  listInspections,
} from "@/lib/inspection";
import { barOf, type InspectionBar } from "@/lib/inspection/text";
import { todayIn } from "@/lib/tasks/calendar-days";

/** What the form needs that opens an area. */
export type Opening = {
  workspaceId: string;
  /** Today for the account, YYYY-MM-DD. */
  today: string;
  asksSecondPerson: boolean;
  /** Whether the member hears of it only after the end. */
  tellsAfterEnd: boolean;
  /** The own open inspections by the id of the member. */
  open: Record<string, string>;
};

/** What the pages of the administration show of inspections. */
export async function loadInspections(actor: Actor, workspaceId: string) {
  const [denied, settings, inspections, timeZone] = await Promise.all([
    inspectionDenied(actor, workspaceId),
    getInspectionSettings(actor, workspaceId),
    listInspections(actor, workspaceId),
    getTimeZone(actor),
  ]);
  const { accountId } = actor;
  const bars: InspectionBar[] = inspections.map((one) =>
    barOf(one, { accountId, timeZone }),
  );
  const opening: Opening | null =
    denied === null && settings?.rules.access === "reason"
      ? {
          workspaceId,
          today: todayIn(timeZone),
          asksSecondPerson: settings.rules.second_person === "on",
          tellsAfterEnd: settings.rules.notify === "after_end",
          open: Object.fromEntries(
            inspections.flatMap(({ id, own, state, member }) =>
              own && state === "open" && member ? [[member.id, id]] : [],
            ),
          ),
        }
      : null;
  return { denied, settings, timeZone, bars, opening };
}
