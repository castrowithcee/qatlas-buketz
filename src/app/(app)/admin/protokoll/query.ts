import type {
  AccountEventAction,
  AccountEvent,
} from "@/lib/accounts/administration";
import { ADMIN_LOG_PATH } from "@/lib/auth/routes";

export const ACTIONS: Record<AccountEvent["action"], string> = {
  locked: "Konto gesperrt",
  unlocked: "Konto entsperrt",
  password_reset: "Passwort zurückgesetzt",
  second_factor_reset: "Zweitfaktor zurückgesetzt",
  deleted: "Konto gelöscht",
  workspace_deleted: "Workspace gelöscht",
  workspace_restored: "Workspace zurückgeholt",
  workspace_purged: "Workspace endgültig gelöscht",
};

export type LogQuery = {
  action: AccountEventAction | null;
  from: string | null;
  to: string | null;
  before: string | null;
};

// At most 18 digits, so that the value always fits the bigint of the database.
const EVENT_ID = /^[1-9]\d{0,17}$/;

/** A real day as the date input writes it; the database knows no year 0. */
function day(value: string | string[] | undefined): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const time = Date.parse(`${value}T00:00:00Z`);
  if (value < "0001" || Number.isNaN(time)) return null;
  return new Date(time).toISOString().startsWith(value) ? value : null;
}

/** Invalid values are ignored, so that such an address shows the unfiltered log. */
export function readLogQuery(
  params: Record<string, string | string[] | undefined>,
): LogQuery {
  const { art, vor } = params;
  return {
    action:
      typeof art === "string" && Object.hasOwn(ACTIONS, art)
        ? (art as AccountEventAction)
        : null,
    from: day(params.von),
    to: day(params.bis),
    before: typeof vor === "string" && EVENT_ID.test(vor) ? vor : null,
  };
}

export function logPath(query: LogQuery): string {
  const params = new URLSearchParams();
  if (query.action) params.set("art", query.action);
  if (query.from) params.set("von", query.from);
  if (query.to) params.set("bis", query.to);
  if (query.before) params.set("vor", query.before);
  return params.size ? `${ADMIN_LOG_PATH}?${params}` : ADMIN_LOG_PATH;
}
