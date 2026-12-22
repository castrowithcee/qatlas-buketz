import type {
  AccountPageCursor,
  AccountStatus,
} from "@/lib/accounts/administration";
import { ADMIN_ACCOUNTS_PATH } from "@/lib/auth/routes";

/** The status filter as it stands in the address. */
export const STATUS_PARAMS = {
  aktiv: "active",
  gesperrt: "locked",
  geloescht: "deleted",
} as const satisfies Record<string, AccountStatus>;

export type AccountQuery = {
  search: string;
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
    search: text(params.suche)?.trim() ?? "",
    status:
      status && Object.hasOwn(STATUS_PARAMS, status)
        ? (status as keyof typeof STATUS_PARAMS)
        : null,
    after: name !== null && id && UUID.test(id) ? { name, id } : null,
  };
}

export function accountListPath(query: AccountQuery): string {
  const params = new URLSearchParams();
  if (query.search) params.set("suche", query.search);
  if (query.status) params.set("status", query.status);
  if (query.after) {
    params.set("nach", query.after.id);
    params.set("name", query.after.name);
  }
  return params.size ? `${ADMIN_ACCOUNTS_PATH}?${params}` : ADMIN_ACCOUNTS_PATH;
}
