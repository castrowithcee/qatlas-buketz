import { ApiError, errors } from "@/lib/api/errors";
import { archived } from "@/app/api/v1/bases/answer";
import type {
  ChangeBaseAppResult,
  CreateAppPageResult,
  CreateBaseAppResult,
  DeleteBaseAppResult,
  DuplicateBaseAppResult,
  InvalidApp,
  PublishBaseAppResult,
  RestoreBaseAppResult,
  SaveBaseAppDraftResult,
} from "@/lib/apps";
import {
  APP_ADDRESS_MAX_LENGTH,
  APP_ADDRESS_MIN_LENGTH,
} from "@/lib/apps/address-rules";
import { MAX_VIEWS_BYTES } from "@/lib/apps/format";

type Refusal = Exclude<
  | ChangeBaseAppResult
  | CreateAppPageResult
  | CreateBaseAppResult
  | DeleteBaseAppResult
  | DuplicateBaseAppResult
  | InvalidApp
  | PublishBaseAppResult
  | RestoreBaseAppResult
  | SaveBaseAppDraftResult,
  {
    status:
      "changed" | "created" | "deleted" | "published" | "restored" | "saved";
  }
>;

export function throwBaseAppRefusal(result: Refusal): never {
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage this base.");
    case "is_public":
      throw errors.forbidden(
        "Everybody on the internet opens this app, so no token publishes it.",
        "Ask a person who manages the base to publish it in the editor.",
      );
    case "archived":
      throw archived();
    case "locked":
    case "restricted":
      throw errors.baseProtected(result.status);
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "invalid_name":
      throw errors.invalidRequest(
        "The name is empty, too long or holds control characters.",
        "name",
      );
    case "invalid_description":
      throw errors.invalidRequest(
        "The description is too long or holds characters that cannot be stored.",
        "description",
      );
    case "unknown_icon":
      throw errors.invalidRequest(
        "Not an icon of the library.",
        "icon",
        "Send the name of another icon of Lucide, or null.",
      );
    case "invalid_color":
      throw errors.invalidRequest("Not a color such as #8c2f3f.", "color");
    case "invalid_after":
      throw new ApiError({
        status: 400,
        code: "invalid_after",
        message: "Not another app of this base.",
        field: "after",
        next: "Name another app of this base, or null for the front.",
      });
    case "invalid_address":
      throw errors.invalidRequest(
        `The name in the address has ${APP_ADDRESS_MIN_LENGTH} to ${APP_ADDRESS_MAX_LENGTH} characters, only a to z, 0 to 9 and single hyphens between them, and does not look like an id.`,
        "address",
      );
    case "reserved_address":
      throw errors.invalidRequest(
        "Qatlas One keeps this name for itself.",
        "address",
        "Send another name, or null for none.",
      );
    case "address_taken":
      throw new ApiError({
        status: 409,
        code: "address_taken",
        message: "Another app has or had this name in its address.",
        field: "address",
        next: "Send another name, or null for none.",
      });
    case "invalid_document": {
      const { path, message } = result.issues[0]!;
      throw new ApiError({
        status: 400,
        code: "invalid_app",
        message: `The document is not in the format${path && ` at ${path}`}: ${message}`,
        field: "document",
        next: "Correct what appIssues names and send it again.",
        appIssues: result.issues,
      });
    }
    case "invalid_bindings":
      throw new ApiError({
        status: 400,
        code: "invalid_bindings",
        message: `The document binds ${result.gaps.length} times to something that is not there or does not fit.`,
        field: "document",
        next: "Correct what appGaps names by page and block and send it again.",
        appGaps: result.gaps,
      });
    case "unknown_table":
      throw new ApiError({
        status: 400,
        code: "unknown_table",
        message: "The base has no such table.",
        field: "tableId",
        next: "Name a table of this base. Only the template empty needs none.",
      });
    case "unfit_table":
      throw new ApiError({
        status: 400,
        code: "unfit_table",
        message: `The table has no field of type ${result.lack === "image" ? "file" : "single_select or person"} besides its first one, which this template needs.`,
        field: "template",
        next: "Add such a field to the table, or choose another template.",
      });
    case "views_too_large":
      throw errors.tooLarge(
        `The views have more than ${MAX_VIEWS_BYTES} bytes of settings.`,
        "document",
        "Show fewer views, or views with fewer conditions and fields.",
      );
  }
}

/** What only those who manage the base read. */
export function throwUnread(status: "not_found" | "forbidden"): never {
  return throwBaseAppRefusal({ status });
}
