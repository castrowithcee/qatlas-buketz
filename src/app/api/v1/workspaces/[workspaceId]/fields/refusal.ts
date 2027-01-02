import type { ConversionDenied } from "@/lib/fields";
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

/** The refusals of the preview and of the conversion of a type. */
export function throwConversionRefusal(refusal: ConversionDenied): never {
  switch (refusal.status) {
    case "archived":
      throw errors.conflict(
        "The field is archived, its values cannot change.",
        undefined,
        "Bring the field back first: PATCH it with archived false.",
      );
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
