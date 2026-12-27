import type {
  AccountPageCursor,
  AccountStatus,
} from "@/lib/accounts/administration";
import { ADMIN_ACCOUNTS_PATH } from "@/lib/auth/routes";

/** The values of `status` in the address, and what each one lists. */
export const STATUS_PARAMS = {
  aktiv: { status: "active" },
  // Without locked ones, as app.read_instance_overview counts guests.
  gaeste: { status: "active", guests: true },
  gesperrt: { status: "locked" },
  geloescht: { status: "deleted" },
} as const satisfies Record<
  string,
  { status?: AccountStatus; guests?: boolean }
>;

export type AccountQuery = {
  text: string;
  status: keyof typeof STATUS_PARAMS | null;
  after: AccountPageCursor | null;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The database refuses a NUL byte, and a repeated parameter has no single value. */
const text = (value: string | string[] | undefined) =>
  typeof value === "string" && !value.includes("\0") ? value : null;

/** Invalid values are ignored, so that such an address shows the first page. */
export function readAccountQuery(
  params: Record<string, string | string[] | undefined>,
): AccountQuery {
  const status = text(params.status);
  const name = text(params.name);
  const id = text(params.nach);
  return {
    text: text(params.suche)?.trim() ?? "",
    status:
      status && Object.hasOwn(STATUS_PARAMS, status)
        ? (status as keyof typeof STATUS_PARAMS)
        : null,
    after: name !== null && id && UUID.test(id) ? { name, id } : null,
  };
}

/** The query string of a search and filter, with its question mark. */
export function accountQuery(
  query: Pick<AccountQuery, "text" | "status">,
  after: AccountPageCursor | null = null,
): string {
  const params = new URLSearchParams();
  if (query.text) params.set("suche", query.text);
  if (query.status) params.set("status", query.status);
  if (after) {
    params.set("nach", after.id);
    params.set("name", after.name);
  }
  return params.size ? `?${params}` : "";
}

export const accountListPath = (query: AccountQuery) =>
  ADMIN_ACCOUNTS_PATH + accountQuery(query, query.after);
