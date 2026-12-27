import { errors } from "@/lib/api/errors";
import type { AdministrationDenied } from "@/lib/permissions";

export function throwAuditRefusal(status: AdministrationDenied): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not read the audit log of the workspace.",
      );
    case "totp_required":
      throw errors.totpRequired();
  }
}
