import { accessCursorSchema } from "@/lib/api/endpoints/zugriffsuebersicht";
import { errors } from "@/lib/api/errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  project,
  selectFields,
} from "@/lib/api/query";
import type { AccessCursor } from "@/lib/access";
import type { AdministrationDenied } from "@/lib/permissions";

type ListInput = {
  limit: number;
  cursor?: string;
  fields?: string;
  q?: string;
};

/** What every list of the overview is asked with. */
export const pageInput = ({ limit, cursor, q }: ListInput) => ({
  limit,
  after: cursor ? decodeCursor(cursor, accessCursorSchema) : null,
  search: q,
});

/** The answer of every list, more is what it carries besides its entries. */
export function accessResponse(
  request: Request,
  { fields }: ListInput,
  core: readonly string[],
  items: Record<string, unknown>[],
  next: AccessCursor | null,
  more: Record<string, unknown>,
): Response {
  const selected = selectFields(fields, core);
  return listResponse(
    request,
    items.map((item) => project(item, selected)),
    next ? encodeCursor(next) : null,
    more,
  );
}

export function throwAccessRefusal(status: AdministrationDenied): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not see who has access in the workspace.",
      );
    case "totp_required":
      throw errors.totpRequired();
  }
}
