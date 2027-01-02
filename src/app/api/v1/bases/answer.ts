import { ApiError, errors } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { placeMemberAnswer } from "@/app/api/v1/place-member-answer";
import { throwResponsibleGroupRefusal } from "@/app/api/v1/responsible-group";
import {
  getBase,
  type Base,
  type BaseConversionDenied,
  type ChangeBasePageViewResult,
  type ChangeBaseFieldOptionResult,
  type ChangeBaseFieldResult,
  type ChangeBaseResult,
  type ChangeBaseTableResult,
  type ChangeBaseViewResult,
  type CreateBaseFieldOptionResult,
  type CreateBaseFieldResult,
  type CreateBaseResult,
  type CreateBaseTableResult,
  type ConvertBaseFieldResult,
  type CreateBaseViewResult,
  type FormulaInUse,
  MAX_PAGE_VIEWS,
  type RemoveBaseViewResult,
  type WriteBaseEntryResult,
} from "@/lib/bases";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";

export function toAnswer({
  id,
  name,
  personalAreaId,
  description,
  archived,
  protection,
  responsibleGroup,
  timeZone,
  version,
  roleName,
  tables,
}: Base) {
  return {
    id,
    name,
    personalAreaId,
    description,
    archived,
    protection,
    responsibleGroup,
    timeZone,
    version,
    role: roleName,
    tables,
  };
}

const invalidName = () =>
  errors.invalidRequest(
    "The name is empty, too long or holds control characters.",
    "name",
  );
const invalidDescription = () =>
  errors.invalidRequest(
    "The description is too long or holds characters that cannot be stored.",
    "description",
  );

type Refusal =
  | Exclude<CreateBaseResult, { status: "created" }>
  | Exclude<ChangeBaseResult, { status: "changed" }>;

export function throwBaseRefusal(
  result: Refusal,
  forbidden: string,
  groupField: "responsibleGroup" | "responsibleGroupId",
): never {
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(forbidden);
    case "locked":
    case "restricted":
      throw errors.baseProtected(result.status);
    case "invalid_name":
      throw invalidName();
    case "invalid_description":
      throw invalidDescription();
    case "invalid_time_zone":
      throw errors.invalidRequest(
        "Not the name of a known time zone.",
        "timeZone",
        "Send a name of the IANA time zone database, such as Europe/Berlin.",
      );
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "unknown_group":
    case "invalid_role":
    case "role_not_assignable":
    case "last_manager":
      return throwResponsibleGroupRefusal("base", result.status, groupField);
  }
}

export const archived = () =>
  new ApiError({
    status: 409,
    code: "base_archived",
    message: "An archived base keeps its tables as they are.",
    next: "Bring the base back first: PATCH it with archived false.",
  });

const invalidAfter = () =>
  new ApiError({
    status: 400,
    code: "invalid_after",
    message: "Not another one of the same list.",
    field: "after",
    next: "Name another one of the same list, or null for the front.",
  });

const MOST_NAMED = 10;
/** Such as: "Total" in the table "Orders" of the base "Shop", 2 that the account may not see. */
function dependentNames({ fields, hidden }: FormulaInUse): string {
  const more = fields.length - MOST_NAMED;
  return [
    ...fields
      .slice(0, MOST_NAMED)
      .map(
        ({ name, tableName, baseName }) =>
          `"${name}" in the table "${tableName}" of the base "${baseName}"`,
      ),
    ...(more > 0 ? [`${more} more`] : []),
    ...(hidden > 0 ? [`${hidden} that the account may not see`] : []),
  ].join(", ");
}

type FieldRefusal =
  | Exclude<CreateBaseFieldResult, { status: "created" }>
  | Exclude<ChangeBaseFieldResult, { status: "changed" }>
  | Exclude<CreateBaseFieldOptionResult, { status: "created" }>
  | Exclude<ChangeBaseFieldOptionResult, { status: "changed" }>;

/** The refusals of the preview and of the conversion of a type. */
export function throwBaseConversionRefusal(
  result:
    | BaseConversionDenied
    | Exclude<ConvertBaseFieldResult, { status: "started" }>,
): never {
  const conflict = (
    code: string,
    message: string,
    field: string,
    next: string,
  ) => new ApiError({ status: 409, code, message, field, next });
  switch (result.status) {
    case "same_type":
      throw conflict(
        "same_type",
        "The field already has this type.",
        "type",
        "Choose another type, or leave it as it is.",
      );
    case "not_convertible":
      throw conflict(
        "not_convertible",
        "The field cannot be converted to this type.",
        "type",
        result.targets.length > 0
          ? `Possible from its current type: ${result.targets.join(", ")}. Otherwise create a new field.`
          : "Its current type cannot be converted at all. Create a new field with the wanted type.",
      );
    case "invalid_first_field":
      throw new ApiError({
        status: 400,
        code: "invalid_first_field",
        message: "The first field names the entries, which this type cannot.",
        field: "type",
        next: "Choose a type that reads as one line, or move another field to the front first.",
      });
    case "already_converting":
      throw conflict(
        "conversion_running",
        "The values of the field are still being converted.",
        "type",
        "Read the field until its conversion is null, then ask for the preview again.",
      );
    case "too_many_options":
      throw conflict(
        "too_many_options",
        `The field would get more than ${result.limit} options.`,
        "type",
        "Keep the type, or make the values alike first.",
      );
    case "outdated":
      throw conflict(
        "conversion_outdated",
        "Nothing was changed. The field, its options or what reads it changed since the preview.",
        "state",
        "Read the preview again, check it and send its state with a new Idempotency-Key.",
      );
    case "unconfirmed":
      throw conflict(
        "conversion_unconfirmed",
        `Nothing was changed. ${result.notConvertible} values cannot be converted and would be lost, which is more than 'emptied' confirms.`,
        "emptied",
        "Check the preview and send its values.notConvertible as 'emptied' with a new Idempotency-Key.",
      );
    default:
      return throwBaseFieldRefusal(result);
  }
}

export function throwBaseFieldRefusal(result: FieldRefusal): never {
  const invalid = (
    code: string,
    message: string,
    field: string,
    next: string,
  ) => new ApiError({ status: 400, code, message, field, next });
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage this base.");
    case "invalid_icon":
      throw invalid(
        "invalid_icon",
        "Not an icon of the library of Qatlas One.",
        "icon",
        "Send a name of the library, or null for none.",
      );
    case "invalid_name":
      throw invalidName();
    case "invalid_description":
      throw invalidDescription();
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "locked":
    case "restricted":
      throw errors.baseProtected(result.status);
    case "archived":
      throw archived();
    case "invalid_format":
      throw invalid(
        "invalid_format",
        "Only a number and a formula have a format, and a number always has one.",
        "format",
        "Leave format out, or use a field of type number.",
      );
    case "unfit_format":
      throw invalid(
        "unfit_format",
        "The formula does not result in a number or a list of numbers, or depends on something that the account may not see.",
        "format",
        "Send format null, together with the formula if both change.",
      );
    case "invalid_label":
      throw errors.invalidRequest(
        "Only a button has a label, of 1 to 50 characters without control characters.",
        "label",
      );
    case "computed_type":
      throw invalid(
        "computed_type",
        "A computed field, a lookup and a formula are neither required nor have a default.",
        "type",
        "Leave required and defaultValue out.",
      );
    case "link_type":
      throw invalid(
        "link_type",
        "A link, a field with files and a button are neither required nor have a default.",
        "type",
        "Leave required and defaultValue out.",
      );
    case "invalid_link":
      throw errors.invalidRequest(
        "A field of type link needs link, and only that type has it.",
        "link",
      );
    case "invalid_lookup":
      throw errors.invalidRequest(
        "A field of type lookup needs lookup, and only that type has it.",
        "lookup",
      );
    case "unknown_link_field":
      throw invalid(
        "unknown_link_field",
        "Not a field of type link of this table.",
        "lookup.linkFieldId",
        "Name a link field of this table, or create one first.",
      );
    case "unknown_target_field":
      throw invalid(
        "unknown_target_field",
        "Not a field of the linked table that the account can see.",
        "lookup.fieldId",
        "Name a field of the table that the link field leads to.",
      );
    case "unfit_aggregation":
      throw invalid(
        "unfit_aggregation",
        "The aggregation does not fit what the field links to or the type of the field it reads.",
        "lookup.aggregation",
        "Use count for tasks, projects and pages, sum and average for a number, min and max for a number, a date or a time, and list for any field but a link, one with files or another lookup. Of a formula the type of its values counts.",
      );
    case "unstored_formula":
      throw invalid(
        "unstored_formula",
        "The formula depends on links or on the time and is calculated whenever it is read.",
        "lookup.fieldId",
        "Name a formula that reads nothing but fields of its own entry, or another field.",
      );
    case "no_formula":
      throw errors.invalidRequest(
        "A field of type formula needs formula, and only that type has it.",
        "formula",
      );
    case "invalid_formula":
      throw new ApiError({
        status: 400,
        code: "invalid_formula",
        message: result.errors[0]!.message,
        field: "formula",
        next: "Correct what formulaErrors names and send it again.",
        formulaErrors: result.errors,
      });
    case "formula_in_use":
      throw new ApiError({
        status: 409,
        code: "formula_in_use",
        message: `These fields read it and would no longer work: ${dependentNames(result)}.`,
        next: "Change those fields first, then send the change again with a new Idempotency-Key.",
      });
    case "unknown_target":
      throw invalid(
        "unknown_target",
        "Not a table of this workspace that the account can see.",
        "link.tableId",
        "Name a table of a base in the same workspace.",
      );
    case "invalid_other_name":
      throw errors.invalidRequest(
        "The name is empty, too long or holds control characters.",
        "link.otherSide.name",
      );
    case "other_forbidden":
      throw errors.forbidden(
        "The account may not manage the base of the linked table, which another side needs.",
      );
    case "other_archived":
      throw archived();
    case "several_links":
      throw new ApiError({
        status: 409,
        code: "several_links",
        message: `${result.entryCount} ${result.entryCount === 1 ? "entry has" : "entries have"} more than one link in this field.`,
        next: "Leave at most one link in each of them, hidden ones and those to something in the trash included, then send the change again with a new Idempotency-Key.",
      });
    case "invalid_default":
      throw errors.invalidRequest(result.message, "defaultValue");
    case "invalid_after":
      throw invalidAfter();
    case "invalid_first_field":
      throw invalid(
        "invalid_first_field",
        "The first field names the entry and cannot have this type.",
        "after",
        "Keep a field of type text, url, email, number, date or single_select in front.",
      );
    case "no_options":
      throw new ApiError({
        status: 409,
        code: "no_options",
        message: "A field of this type has no options.",
        next: "Use a field of type single_select or multi_select.",
      });
  }
}

/** Why an entry was not written, for a single call and for its place in one that writes many. */
export function baseEntryRefusal(
  result: Exclude<WriteBaseEntryResult, { entry: unknown }>,
): ApiError {
  switch (result.status) {
    case "not_found":
    case "no_entry":
      return errors.notFound();
    case "forbidden":
      return errors.forbidden("The account may not edit in this base.");
    case "locked":
    case "restricted":
      return errors.baseProtected(result.status);
    case "archived":
      return archived();
    case "version_conflict":
      return errors.versionConflict(result.currentVersion);
    case "invalid_value":
      return errors.invalidRequest(result.message, `values.${result.fieldId}`);
    case "invalid_description":
      return invalidDescription();
    case "unknown_revision":
      return errors.invalidRequest(
        "The description has no such revision yet.",
        "descriptionRevision",
        "Read the entry and send its descriptionRevision.",
      );
    case "description_conflict":
      return new ApiError({
        status: 409,
        code: "block_conflict",
        message:
          "Nothing was changed. Others changed the description in the meantime.",
        field: "description",
        next: "Apply the change to current.description and send it with current.descriptionRevision and a new Idempotency-Key.",
        current: result.current,
      });
    case "invalid_after":
      return invalidAfter();
    case "named_twice":
      return errors.invalidRequest("The entry is named twice.", "id");
  }
}

/** Why the files attached to an entry stay as they are. */
export function baseEntryFileRefusal({
  status,
}: {
  status:
    | "not_found"
    | "forbidden"
    | "archived"
    | "locked"
    | "restricted"
    | "file_unknown"
    | "file_limit";
}): ApiError {
  switch (status) {
    case "not_found":
      return errors.notFound();
    case "forbidden":
      return errors.forbidden("The account may not edit in this base.");
    case "locked":
    case "restricted":
      return errors.baseProtected(status);
    case "archived":
      return archived();
    case "file_unknown":
      return errors.notFound("There is no such file.");
    case "file_limit":
      return errors.conflict(
        `At most ${MAX_ENTRY_FILES} files, with those that the account cannot see or that are in the trash.`,
        "file",
        "Remove one of the others first, then send this again with a new Idempotency-Key.",
      );
  }
}

type TableRefusal =
  | Exclude<CreateBaseTableResult, { status: "created" }>
  | Exclude<ChangeBaseTableResult, { status: "changed" }>;

export function throwBaseTableRefusal(result: TableRefusal): never {
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage this base.");
    case "invalid_name":
      throw invalidName();
    case "invalid_description":
      throw invalidDescription();
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "locked":
    case "restricted":
      throw errors.baseProtected(result.status);
    case "archived":
      throw archived();
    case "invalid_after":
      throw new ApiError({
        status: 400,
        code: "invalid_after",
        message: "Not another table of this base.",
        field: "after",
        next: "Name another table of this base, or null for the front.",
      });
  }
}

export function baseViewRefusal(
  result:
    | Exclude<CreateBaseViewResult, { status: "created" }>
    | Exclude<ChangeBaseViewResult, { status: "changed" }>
    | Exclude<RemoveBaseViewResult, { status: "removed" }>,
): ApiError {
  switch (result.status) {
    case "not_found":
      return errors.notFound();
    case "forbidden":
      return errors.forbidden("The account may not change or share this view.");
    case "locked":
    case "restricted":
      return errors.baseProtected(result.status);
    case "author_gone":
      return errors.conflict(
        "The author of the view no longer exists, so it cannot become personal again.",
        "shared",
        "Keep the view shared or delete it.",
      );
    case "invalid_name":
      return errors.invalidRequest("The name is empty or too long.", "name");
    case "invalid_options": {
      if (result.ignored.some(({ fieldId }) => fieldId === null)) {
        return errors.invalidRequest(
          "A board needs a group by a field of the type single_select or person.",
          "options",
        );
      }
      const parts = result.ignored.map(
        ({ key, fieldId }) => `${key} ${fieldId}`,
      );
      return errors.invalidRequest(
        `The table does not offer: ${[...new Set(parts)].join(", ")}.`,
        "options",
      );
    }
    case "invalid_after":
      return invalidAfter();
    case "version_conflict":
      return errors.versionConflict(result.currentVersion);
  }
}

export function basePageViewRefusal(
  result: Exclude<ChangeBasePageViewResult, { view: unknown }>,
): ApiError {
  switch (result.status) {
    case "forbidden":
      return errors.forbidden("The account may not edit this page.");
    case "restricted":
      return errors.pageRestricted();
    case "locked":
      return errors.pageLocked();
    case "unknown_table":
      return errors.notFound("There is no such table in this base.");
    case "too_many":
      return errors.conflict(
        `The page already has ${MAX_PAGE_VIEWS} views of bases.`,
        undefined,
        "Let the block name one of the page that it has already, or a saved view of the table.",
      );
    default:
      return baseViewRefusal(result);
  }
}

/** 204 for a change of the members, or the refusal. */
export function memberAnswer(
  actor: Actor,
  baseId: string,
  status: Parameters<typeof placeMemberAnswer>[2],
): Promise<Response> {
  return placeMemberAnswer("base", () => getBase(actor, baseId), status);
}
