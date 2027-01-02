import type {
  ConversionDenied,
  DetachFieldResult,
  PromotionDenied,
} from "@/lib/fields";
import type { AdministrationDenied } from "@/lib/permissions";
import { ApiError, errors } from "@/lib/api/errors";

/** The refusals that the endpoints of custom fields have in common. */
export function throwFieldRefusal(
  status:
    | AdministrationDenied
    | "invalid_name"
    | "invalid_description"
    | "invalid_after"
    | "invalid_options"
    | "invalid_icon"
    | "no_options",
): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not manage these fields. A field of the workspace needs the permission to manage its catalogs, a field of one project the permission to manage that project.",
      );
    case "totp_required":
      throw errors.totpRequired();
    case "invalid_name":
      throw errors.invalidRequest(
        "The name is empty or longer than 100 characters.",
        "name",
      );
    case "invalid_description":
      throw errors.invalidRequest(
        "The description is longer than 2000 characters or cannot be stored.",
        "description",
      );
    case "invalid_after":
      throw errors.invalidRequest(
        "'after' must name another entry of this list.",
        "after",
      );
    case "invalid_options":
      throw errors.invalidRequest(
        "Only single_select and multi_select have options, each with its own name.",
        "options",
      );
    case "invalid_icon":
      throw errors.invalidRequest(
        "'icon' must be the name of an icon in the library of Qatlas One, or null.",
        "icon",
      );
    case "no_options":
      throw errors.conflict(
        "The type of this field has no options.",
        undefined,
        "Use a field of the type single_select or multi_select.",
      );
  }
}

const throwArchived = (message: string): never => {
  throw errors.conflict(
    message,
    undefined,
    "Bring the field back first: PATCH it with archived false.",
  );
};

/** The refusals of the check and of the promotion to a field of the workspace. */
export function throwPromotionRefusal(
  status: PromotionDenied["status"],
): never {
  switch (status) {
    case "archived":
      return throwArchived("The field is archived.");
    case "of_workspace":
      throw errors.conflict(
        "The field belongs to the workspace already.",
        undefined,
        "Every project can use it: add it where it is missing.",
      );
    case "forbidden":
      throw errors.forbidden(
        "The account may not do this. It needs the permission to manage the project of the field and the one to manage the catalogs of the workspace.",
      );
    default:
      return throwFieldRefusal(status);
  }
}

/** The refusals of the detachment of a field of the workspace for one project. */
export function throwDetachmentRefusal(
  status: Exclude<DetachFieldResult["status"], "detached" | "version_conflict">,
): never {
  switch (status) {
    case "archived":
      return throwArchived("The field is archived.");
    case "invalid_project":
      throw errors.invalidRequest(
        "There is no such project in this workspace, or it is hidden from this account.",
        "projectId",
      );
    case "forbidden":
      throw errors.forbidden(
        "The account may not change the fields of this project. It needs the permission to manage the project.",
      );
    case "automations_forbidden":
      throw errors.forbidden(
        "Nothing was changed. Automations of the project name this field and would change with it, and the token may not change webhooks and automations.",
      );
    case "of_project":
      throw errors.conflict(
        "The field belongs to a project alone already.",
        undefined,
        "Change the field itself.",
      );
    case "not_bound":
      throw errors.conflict(
        "The tasks of this project do not use the field.",
        "projectId",
        "Create a field for this project instead.",
      );
    case "not_found":
      return throwFieldRefusal(status);
  }
}

/** The refusals of the preview and of the conversion of a type. */
export function throwConversionRefusal(refusal: ConversionDenied): never {
  switch (refusal.status) {
    case "archived":
      return throwArchived("The field is archived, its values cannot change.");
    case "same_type":
      throw errors.conflict(
        "The field already has this type.",
        "type",
        "Choose another type, or leave it as it is.",
      );
    case "not_convertible":
      throw errors.conflict(
        "The field cannot be converted to this type.",
        "type",
        refusal.targets.length > 0
          ? `Possible from its current type: ${refusal.targets.join(", ")}. Otherwise create a new field with the wanted type and archive this one.`
          : "Its current type cannot be converted at all. Create a new field with the wanted type and archive this one.",
      );
    case "hidden_options":
      throw new ApiError({
        status: 409,
        code: "conversion_hidden_options",
        message:
          "Nothing was changed. A new option would be named after a value that this account cannot see.",
        field: "type",
        next: "Ask an owner of the workspace to convert the field, an owner sees every value.",
      });
    default:
      return throwFieldRefusal(refusal.status);
  }
}
