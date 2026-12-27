import {
  AUDIT_ACTIONS,
  AUDIT_CHANNELS,
  type AuditAction,
  type AuditChannel,
  type AuditFilter,
} from "@/lib/audit";
import { fromLocalTime } from "@/lib/tasks/local-time";
import { addDays } from "@/lib/tasks/calendar-days";
import { logDays, type LogState } from "@/app/_ui/log/address";

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A token stands in the filter of persons, told apart from an account by this. */
export const AGENT = "agent:";

export const LOG_FILTERS = {
  person: (value: string) =>
    UUID.test(value.startsWith(AGENT) ? value.slice(AGENT.length) : value),
  art: (value: string) => AUDIT_ACTIONS.includes(value as AuditAction),
  ort: (value: string) => UUID.test(value),
  kanal: (value: string) => AUDIT_CHANNELS.includes(value as AuditChannel),
};

/** The instant at which a calendar day begins; undefined where the database has none. */
function startOf(day: string | null, timeZone: string): string | undefined {
  const at = day && fromLocalTime({ date: day, time: "00:00" }, timeZone);
  return at && /^(?!0000)\d{4}-/.test(at) ? at : undefined;
}

/** What the address asks for, as the audit log is read. */
export function auditFilter(
  state: LogState,
  now: string,
  timeZone: string,
): AuditFilter {
  const chosen = <T extends string>(id: string) =>
    state.filters[id] as T[] | undefined;
  const persons = chosen("person");
  const days = logDays(state, now, timeZone);
  return {
    // PostgreSQL takes no NUL in text.
    search: state.text.replaceAll("\0", "") || undefined,
    actions: chosen<AuditAction>("art"),
    accountIds: persons?.filter((value) => !value.startsWith(AGENT)),
    tokenIds: persons
      ?.filter((value) => value.startsWith(AGENT))
      .map((value) => value.slice(AGENT.length)),
    placeIds: chosen("ort"),
    channels: chosen<AuditChannel>("kanal"),
    from: startOf(days.from, timeZone),
    to: startOf(days.to && addDays(days.to, 1), timeZone),
  };
}
