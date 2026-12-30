import { errors } from "@/lib/api/errors";
import type { VersionConflict } from "@/lib/db/version";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
} from "@/lib/pages/rules";
import type {
  InvalidTemplate,
  PartRefusal,
  PlaceUseRefusal,
  ReplaceRefusal,
  SavedWithout,
  SaveRefusal,
  Template,
  UseRefusal,
} from "@/lib/templates";
import {
  TEMPLATE_ENTRIES_MAX_BYTES,
  TEMPLATE_MAX_APPS,
  TEMPLATE_MAX_BOARDS,
  TEMPLATE_MAX_ENTRIES,
  TEMPLATE_MAX_FIELDS,
  TEMPLATE_MAX_TASKS,
} from "@/lib/templates/rules";

/** The template, and what whoever saved it has to know now. */
export const savedAnswer = ({
  template,
  hidden,
  omitted,
}: { template: Template } & SavedWithout) => ({
  ...template,
  ...{ hidden, omitted },
});

const NEWER =
  "The template was saved by a newer version of the app and cannot be read.";
const UPDATE = "Tell the operator to update the app.";

export function throwPartRefusal({ status }: PartRefusal): never {
  if (status === "not_found") throw errors.notFound();
  throw errors.conflict(NEWER, undefined, UPDATE);
}

/** The refusals of saving, replacing, changing and deleting. */
export function throwTemplateRefusal(
  refusal: SaveRefusal | ReplaceRefusal | InvalidTemplate | VersionConflict,
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not do this with the template, or does not manage the place of the original.",
        "Ask whoever saved the template, manages the place or administers the workspace.",
      );
    case "built_in":
      throw errors.forbidden(
        "Nobody can change, replace or delete a template that comes with the app.",
        "Make something of it and save that as a template of its own.",
      );
    case "totp_required":
      throw errors.totpRequired();
    case "source_gone":
      throw errors.conflict(
        "Nothing was changed. The original of the template does not exist any more, or the account does not see it.",
        undefined,
        "Save a new template from something else and delete this one.",
      );
    case "too_many_pages":
      throw errors.conflict(
        `Nothing was saved. A template has at most ${COPY_MAX_PAGES} pages.`,
        undefined,
        "Save it without the pages below or a page further down, a project or teamspace without its pages.",
      );
    case "too_many_tasks":
      throw errors.conflict(
        `Nothing was saved. A template has at most ${TEMPLATE_MAX_TASKS} tasks.`,
        undefined,
        "Save it without the tasks, or delete or move those that are not to be in it first.",
      );
    case "too_many_boards":
      throw errors.conflict(
        `Nothing was saved. A template has at most ${TEMPLATE_MAX_BOARDS} boards.`,
        undefined,
        "Save it without the boards.",
      );
    case "too_many_fields":
      throw errors.conflict(
        `Nothing was saved. A template of a base has at most ${TEMPLATE_MAX_FIELDS} fields.`,
        undefined,
        "Delete tables or fields that are not to be in it first.",
      );
    case "too_many_apps":
      throw errors.conflict(
        `Nothing was saved. A template of a base has at most ${TEMPLATE_MAX_APPS} apps.`,
        undefined,
        "Delete apps that are not to be in it first.",
      );
    case "too_many_entries":
      throw errors.conflict(
        `Nothing was saved. A template of a base has at most ${TEMPLATE_MAX_ENTRIES} entries of each table.`,
        undefined,
        "Save it without withEntries, or a copy of the base that has fewer.",
      );
    case "entries_too_large":
      throw errors.conflict(
        `Nothing was saved. The entries of a template have at most ${TEMPLATE_ENTRIES_MAX_BYTES} bytes together.`,
        undefined,
        "Save it without withEntries, or a copy of the base that has fewer.",
      );
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
    case "unreadable":
      throw errors.conflict(
        "Nothing was saved. One of the pages is too large, damaged or was written by a newer version of the app.",
        undefined,
        "Leave that page out.",
      );
    default:
      return throwFilesRefusal(refusal);
  }
}

function throwFilesRefusal({
  status,
}: {
  status: "too_much_to_copy" | "copy_failed";
}): never {
  if (status === "too_much_to_copy") {
    throw errors.conflict(
      `Nothing was changed. One call copies at most ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together.`,
      undefined,
      "Remove files first, or take fewer pages.",
    );
  }
  throw errors.unavailable(
    undefined,
    "Nothing was changed. The files could not be copied, because the storage did not take or give their contents.",
  );
}

/** The refusals of making a project, teamspace or base. */
export function throwPlaceUseRefusal(refusal: PlaceUseRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not create projects, teamspaces or bases in this workspace, or may not have a personal area there.",
      );
    case "invalid_name":
      throw errors.invalidRequest(
        "The name is empty, too long or holds control characters.",
        "name",
      );
    case "wrong_kind":
      throw errors.invalidRequest(
        "A template of pages or of a board goes into a place, and only one of a base into the personal area.",
        "name",
        "Send the place instead of the name, or leave personal out.",
      );
    case "unreadable":
      throw errors.conflict(`Nothing was created. ${NEWER}`, undefined, UPDATE);
    default:
      return throwFilesRefusal(refusal);
  }
}

export function throwUseRefusal(refusal: UseRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "place_not_found":
      throw errors.notFound("There is no such place.");
    case "forbidden":
    case "place_forbidden":
      throw errors.forbidden("The account may not edit in the target place.");
    case "archived":
      throw errors.conflict(
        "An archived place takes nothing new.",
        "place",
        "Bring the place back first.",
      );
    case "restricted":
      throw errors.pageRestricted();
    case "locked":
      throw errors.pageLocked();
    case "unknown_parent":
      throw errors.invalidRequest("Not a page of this place.", "parentId");
    case "invalid_title":
      throw errors.invalidRequest(
        "The title is empty, too long or holds control characters.",
        "title",
      );
    case "wrong_kind":
      throw errors.invalidRequest(
        "A board goes neither below a page nor onto one, and a template of a project, teamspace or base into no place.",
        undefined,
        "Send the place alone, or for a project, teamspace or base the name alone.",
      );
    case "not_empty":
      throw errors.conflict(
        "Nothing was changed. The page has content already.",
        "pageId",
        "Use the template in the place of the page, which makes a new one.",
      );
    case "unreadable":
      throw errors.conflict(`Nothing was created. ${NEWER}`, undefined, UPDATE);
    case "copy_only":
      throw new Error("Refused a move that was not asked for");
    default:
      return throwFilesRefusal(refusal);
  }
}
