import {
  catalogContracts,
  type ApiCatalog,
} from "@/lib/api/endpoints/kataloge";
import { errors } from "@/lib/api/errors";
import type { AdministrationDenied } from "@/lib/permissions";

/** The catalog a path names. An unknown one is an unknown path. */
export function requestedCatalog(
  raw: string | string[] | undefined,
): ApiCatalog {
  const catalogs = Object.keys(catalogContracts) as ApiCatalog[];
  const catalog = catalogs.find((name) => name === raw);
  if (!catalog) throw errors.notFound();
  return catalog;
}

/** The refusals that adding and changing have in common. */
export function throwRefusal(
  status: AdministrationDenied | "invalid_name",
): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not manage the catalogs. It needs the permission to manage the catalogs of the workspace.",
      );
    case "totp_required":
      throw errors.totpRequired();
    case "invalid_name":
      throw errors.invalidRequest(
        "The name is empty or longer than 100 characters.",
        "name",
      );
  }
}
