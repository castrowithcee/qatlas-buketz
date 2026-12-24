import { ApiError, errors } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { placeMemberAnswer } from "@/app/api/v1/place-member-answer";
import { throwResponsibleGroupRefusal } from "@/app/api/v1/responsible-group";
import {
  getBase,
  type Base,
  type ChangeBaseFieldOptionResult,
  type ChangeBaseFieldResult,
  type ChangeBaseResult,
  type ChangeBaseTableResult,
  type ChangeBaseViewResult,
  type CreateBaseFieldOptionResult,
  type CreateBaseFieldResult,
  type CreateBaseResult,
  type CreateBaseTableResult,
  type CreateBaseViewResult,
  type RemoveBaseViewResult,
  type WriteBaseEntryResult,
} from "@/lib/bases";

export function toAnswer({
  id,
  name,
  description,
  archived,
  responsibleGroup,
  version,
  roleName,
  tables,
}: Base) {
  return {
    id,
    name,
    description,
    archived,
    responsibleGroup,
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
    case "invalid_name":
      throw invalidName();
    case "invalid_description":
      throw invalidDescription();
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

type FieldRefusal =
  | Exclude<CreateBaseFieldResult, { status: "created" }>
  | Exclude<ChangeBaseFieldResult, { status: "changed" }>
  | Exclude<CreateBaseFieldOptionResult, { status: "created" }>
  | Exclude<ChangeBaseFieldOptionResult, { status: "changed" }>;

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
    case "invalid_name":
      throw invalidName();
    case "invalid_description":
      throw invalidDescription();
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "archived":
      throw archived();
    case "invalid_format":
      throw invalid(
        "invalid_format",
        "Only a number has a format.",
        "format",
        "Leave format out, or use a field of type number.",
      );
    case "computed_type":
      throw invalid(
        "computed_type",
        "A computed field and a lookup are neither required nor have a default.",
        "type",
        "Leave required and defaultValue out.",
      );
    case "link_type":
      throw invalid(
        "link_type",
        "A link is neither required nor has a default.",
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
        "Use count for tasks, projects and pages, sum and average for a number, min and max for a number, a date or a time, and list for any field but a link or another lookup.",
      );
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
    case "archived":
      return archived();
    case "version_conflict":
      return errors.versionConflict(result.currentVersion);
    case "invalid_value":
      return errors.invalidRequest(result.message, `values.${result.fieldId}`);
    case "invalid_description":
      return invalidDescription();
    case "invalid_after":
      return invalidAfter();
    case "named_twice":
      return errors.invalidRequest("The entry is named twice.", "id");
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
    case "author_gone":
      return errors.conflict(
        "The author of the view no longer exists, so it cannot become personal again.",
        "shared",
        "Keep the view shared or delete it.",
      );
    case "invalid_name":
      return errors.invalidRequest("The name is empty or too long.", "name");
    case "invalid_options": {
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

/** 204 for a change of the members, or the refusal. */
export function memberAnswer(
  actor: Actor,
  baseId: string,
  status: Parameters<typeof placeMemberAnswer>[2],
): Promise<Response> {
  return placeMemberAnswer("base", () => getBase(actor, baseId), status);
}
