import {
  EVENT_GROUPS,
  EVENT_LABELS,
  type AccountEventAction,
  type AccountEventGroup,
} from "@/lib/accounts/events";
import { logDays, type LogState } from "@/app/_ui/log/address";

// At most 18 digits, so that the value always fits the bigint of the database.
export const EVENT_ID = /^[1-9]\d{0,17}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isGroup = (value: string): value is AccountEventGroup =>
  Object.hasOwn(EVENT_GROUPS, value);

/** `art` takes a group, or a single kind as earlier addresses name it. */
export const LOG_FILTERS = {
  person: (value: string) => UUID.test(value),
  art: (value: string) => isGroup(value) || Object.hasOwn(EVENT_LABELS, value),
};

/** What the address asks for, as the log of the instance is read. */
export function logInput(state: LogState, now: string, timeZone: string) {
  const kinds = state.filters.art ?? [];
  return {
    search: state.text,
    person: state.filters.person ?? [],
    groups: kinds.filter(isGroup),
    actions: kinds.filter((kind) => !isGroup(kind)) as AccountEventAction[],
    ...logDays(state, now, timeZone),
  };
}
