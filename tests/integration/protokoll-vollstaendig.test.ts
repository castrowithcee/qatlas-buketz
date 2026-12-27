import { describe, expect, it } from "vitest";
import { psql } from "./stack";
import { tablesOfWorkspaces } from "./workspace-reste";

// No table of a workspace without a word on the audit log. Whoever adds one gives it a source, see the triggers on
// app.write_audit in the migrations, or names here why nothing in it belongs in the log.

const because = (reason: string, tables: string) =>
  Object.fromEntries(tables.split(/\s+/).map((name) => [name, reason]));

const WITHOUT_SOURCE: Record<string, string> = {
  ...because(
    "the log itself",
    "audit_entry audit_item audit_alert audit_alert_line",
  ),
  ...because(
    "a place, which app.trashed_place tells of",
    "place project teamspace base",
  ),
  ...because("nothing of a personal area is told", "personal"),
  ...because("a protocol of its own", "account_event inspection_event"),
  ...because(
    "of the instance admin, told in app.account_event",
    "workspace_storage_limit",
  ),
  ...because(
    "a part of its object that has a history there or ends with it",
    `task_parent task_dependency task_label task_attachment task_reference object_link field_value
     page_reference page_file_usage page_base_usage base_entry_link_with_trash base_entry_description base_entry_file
     base_entry_reference base_entry_mention base_entry_without_account base_field_option base_link_with_trash
     base_lookup_with_trash base_formula_with_trash base_formula_use base_button board_file_usage board_reference
     base_page_view base_page_form base_app_draft symbol symbol_image`,
  ),
  ...because(
    "told at the end of the transaction, see app.audit_relinked",
    "task_project",
  ),
  ...because(
    "the content or the past of its object, which only the app thins out",
    `task_description_change task_description_head task_description_state task_version task_version_actor task_history
     page_head page_change page_content page_state page_version page_version_actor board_head board_change board_content
     board_state board_version board_version_actor base_app_version base_history_line base_history_part
     base_history_conversion`,
  ),
  ...because(
    "derived from what is told itself",
    `search_entry search_plain search_section search_trash_entry search_word search_word_round file_text file_mention
     link_preview mention_count base_app_entry_count workspace_usage workspace_usage_place
     workspace_storage_change`,
  ),
  ...because(
    "work of the server, which ends by itself",
    `automation_run webhook_delivery base_conversion base_undo base_undo_entry file_upload file_finding file_open
     deadline_told page_notified change change_head purged personal_departure personal_export deleted_workspace
     task_import task_import_item task_origin page_import page_import_item page_import_content page_import_origin
     page_import_source base_import base_import_item base_import_content base_import_link base_import_origin
     base_import_source`,
  ),
  ...because(
    "of a single person, or how something is shown",
    `notification notification_task watch task_claim saved_view workspace_view project_list_view base_view
     base_diagram_position`,
  ),
  ...because(
    "of guests, who have no account and see one board",
    "board_guest board_guest_client board_guest_file board_guest_removed_file",
  ),
  ...because(
    "a guard of the history, the move itself is told from the object",
    "page_departure object_departure",
  ),
  ...because(
    "told by app.create_role, app.change_role and app.delete_role, its only writers",
    "role role_permission",
  ),
  ...because(
    "not connected yet",
    `workspace workspace_bot_protection place_handover base_app_address base_app_bot_protection base_app_edit_link automation webhook inspection inspection_setting label page_type
     project_status project_field project_section task_status task_type field_definition field_option search_synonym`,
  ),
};

const sources = () =>
  psql(
    "postgres",
    `SELECT DISTINCT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND t.tgenabled = 'O' AND c.relnamespace = 'app'::regnamespace
        AND p.pronamespace = 'app'::regnamespace AND p.prosrc ~ 'app\\.write_audit\\('`,
  ).split("\n");

describe("the audit log", () => {
  it("has a source or a reason for every table of a workspace", () => {
    const told = sources();
    const tables = tablesOfWorkspaces();
    expect(
      tables.filter((name) => !told.includes(name) && !WITHOUT_SOURCE[name]),
      "neither a source nor a reason",
    ).toEqual([]);
    expect(
      Object.keys(WITHOUT_SOURCE).filter(
        (name) => told.includes(name) || !tables.includes(name),
      ),
      "a reason for what is told or gone",
    ).toEqual([]);
  });

  it("hears of everything that can be deleted", () => {
    expect(sources()).toEqual(
      expect.arrayContaining([
        ...["task", "page", "board", "file", "file_folder", "file_version"],
        ...["task_comment", "base_comment", "trashed_place", "base_app"],
        ...["base_table_with_trash", "base_field_with_trash"],
        "base_entry_with_trash",
      ]),
    );
  });
});
