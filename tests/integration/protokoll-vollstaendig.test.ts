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
  ...because("of project, teamspace or base, see app.trashed_place", "place"),
  ...because("nothing of a personal area is told", "personal"),
  ...because(
    "a protocol of its own",
    "account_event inspection inspection_event inspection_setting",
  ),
  ...because(
    "of the instance admin, told in app.account_event",
    "workspace_storage_limit",
  ),
  ...because(
    "a part of its object that has a history there or ends with it",
    `task_parent task_dependency task_label task_attachment task_reference object_link field_value
     page_label page_review page_reference page_file_usage page_base_usage base_entry_link_with_trash base_entry_description base_entry_file
     base_entry_reference base_entry_mention base_entry_without_account base_field_option base_link_with_trash
     base_lookup_with_trash base_formula_with_trash base_formula_use base_button board_file_usage board_reference
     base_page_view base_page_form base_app_draft symbol_image template_part`,
  ),
  ...because(
    "told at the end of the transaction, see app.audit_relinked",
    "task_project",
  ),
  ...because(
    "follows from the projects of a task, a new code is told from the project",
    "task_number project_code",
  ),
  ...because(
    "the content or the past of its object, which only the app thins out",
    `task_description_change task_description_head task_description_state task_version task_version_actor task_history
     page_head page_change page_content page_state page_version page_version_actor board_head board_change board_content
     board_state board_version board_version_actor base_app_version base_history_line base_history_part
     base_history_conversion instructions_version automation_version`,
  ),
  ...because(
    "derived from what is told itself",
    `search_entry search_plain search_section search_trash_entry search_word search_word_round file_text file_mention
     link_preview mention_count base_app_entry_count workspace_usage workspace_usage_place
     workspace_storage_change`,
  ),
  ...because(
    "only the name of a status or type whose deletion is told",
    "deleted_catalog_entry",
  ),
  ...because(
    "work of the server, which ends by itself",
    `automation_run webhook_delivery base_conversion base_undo base_undo_entry file_upload file_finding file_open
     deadline_told token_expiry_told page_notified change change_head purged personal_departure personal_export
     task_import task_import_item task_origin page_import page_import_item page_import_content page_import_origin
     page_import_source base_import base_import_item base_import_content base_import_link base_import_origin
     base_import_source template_use workspace_begin`,
  ),
  ...because(
    "of a single person, or how something is shown",
    `notification notification_task watch task_claim saved_view workspace_view project_list_view base_view
     base_diagram_position chat_place_state`,
  ),
  ...because(
    "of guests, who have no account and see one board",
    "board_guest board_guest_client board_guest_file board_guest_removed_file",
  ),
  ...because(
    "coming and going in a channel is no access that anybody administers, and a private one is never told",
    "chat_channel_member",
  ),
  ...because("an answer that is kept for a day", "idempotency_key"),
  ...because(
    "what is said in a channel is nobody's business outside of it",
    "chat_message chat_head chat_thread chat_thread_member chat_thread_agent chat_reaction chat_direct_member chat_with_agent chat_message_link chat_message_mention chat_mentioned_agent chat_message_file chat_inbox chat_inbox_entry chat_agent_seen chat_search_entry",
  ),
  ...because(
    "a guard of the history, the move itself is told from the object",
    "page_departure object_departure",
  ),
  ...because(
    "told by app.create_role, app.change_role and app.delete_role, its only writers",
    "role role_permission",
  ),
  ...because("nothing of a personal area is told", "place_handover"),
  ...because(
    "addresses and secrets of links are never told",
    "base_app_address base_app_edit_link",
  ),
  ...because(
    "how the tasks of a project are arranged, not a setting",
    "project_section",
  ),
};

// The tables whose columns are settings. A source names the columns it tells of, in UPDATE OF or, where it reads
// transition tables, in its arguments. Whoever adds a column adds it there, or names here why it is no setting.
const SETTING_TABLES =
  `workspace workspace_setting audit_alert_mute workspace_bot_protection symbol project teamspace base
  base_app_bot_protection instructions webhook automation status_list type_list task_status task_type label page_type project_status
  search_synonym field_definition field_option project_field template built_in_template_off`.split(
    /\s+/,
  );

const columns = (reason: string, table: string, names: string) =>
  because(
    reason,
    names
      .split(" ")
      .map((name) => `${table}.${name}`)
      .join(" "),
  );
const KEPT = "identity and bookkeeping";

const WITHOUT_COLUMN_SOURCE: Record<string, string> = {
  ...columns(KEPT, "workspace", "id created_at version"),
  ...columns(KEPT, "workspace_setting", "workspace_id version"),
  ...columns(
    "rows are only added and removed, which is told",
    "audit_alert_mute",
    "workspace_id token_id action",
  ),
  ...columns(
    "rows are only added and removed, which is told",
    "built_in_template_off",
    "workspace_id template_id",
  ),
  ...columns(KEPT, "workspace_bot_protection", "workspace_id version"),
  ...columns("follows from the keys", "workspace_bot_protection", "is_test"),
  ...columns(
    KEPT,
    "symbol",
    "id workspace_id project_id teamspace_id base_id page_id board_id version",
  ),
  ...columns(
    "an image that waits for the scan changes nothing yet",
    "symbol",
    "pending_image_id shows_pending",
  ),
  ...columns(KEPT, "project", "id workspace_id created_at updated_at version"),
  ...columns(
    "what a project says about itself, not a setting",
    "project",
    "status_id lead_id start_date target_date color description web_links",
  ),
  ...columns(
    "follows from the list",
    "project",
    "status_list_owner_id type_list_owner_id",
  ),
  ...columns(
    KEPT,
    "status_list",
    "id workspace_id owner_id created_at version",
  ),
  ...columns(KEPT, "type_list", "id workspace_id owner_id created_at version"),
  ...columns(
    KEPT,
    "teamspace",
    "id workspace_id created_at updated_at version",
  ),
  ...columns("content, not a setting", "teamspace", "description"),
  ...columns(KEPT, "base", "id workspace_id created_at updated_at version"),
  ...columns("content, not a setting", "base", "description"),
  ...columns("which entries are examples", "base", "example_entries"),
  ...columns(KEPT, "base_app_bot_protection", "app_id workspace_id base_id"),
  ...columns(
    KEPT,
    "instructions",
    "id workspace_id project_id agent_id version",
  ),
  ...columns(
    KEPT,
    "webhook",
    "id workspace_id project_id base_id created_at version",
  ),
  ...columns("told as cause with paused_at", "webhook", "pause_reason"),
  ...columns("delivery", "webhook", "failures retry_at busy_by busy_until"),
  ...columns(
    KEPT,
    "automation",
    "id workspace_id place_id created_at version published_number",
  ),
  ...columns("told as cause with paused_at", "automation", "pause_reason"),
  ...columns("told as the actor", "webhook", "token_id token_name"),
  ...columns(
    "told as the actor",
    "automation",
    "token_id token_name published_at published_by published_by_token published_token_name deleted_by deleted_by_token deleted_token_name",
  ),
  ...columns("has no effect", "automation", "name draft"),
  ...columns(
    "follows from what is published",
    "automation",
    "watches active_since table_id trigger_type trigger_field trigger_value trigger_comparison action",
  ),
  ...columns(KEPT, "task_status", "id workspace_id list_id created_at version"),
  ...columns(KEPT, "task_type", "id workspace_id list_id created_at version"),
  ...columns(KEPT, "label", "id workspace_id created_at version"),
  ...columns(KEPT, "page_type", "id workspace_id created_at version"),
  ...columns(KEPT, "project_status", "id workspace_id created_at version"),
  ...columns("order alone is no change", "task_status", "position"),
  ...columns("order alone is no change", "task_type", "position"),
  ...columns("order alone is no change", "label", "position"),
  ...columns("order alone is no change", "page_type", "position"),
  ...columns("what the update of the app made of it", "page_type", "label_id"),
  ...columns("order alone is no change", "project_status", "position"),
  ...columns(KEPT, "search_synonym", "id workspace_id created_at version"),
  ...columns("follows from the terms", "search_synonym", "keys"),
  ...columns(KEPT, "field_definition", "id workspace_id created_at version"),
  ...columns(
    "told with deleted_at, or what the worker notes at the end",
    "field_definition",
    "deleted_by deleted_by_token deleted_token_name purge_started_at",
  ),
  ...columns(
    "told with deleted_at, or nobody is to hear of it",
    "field_option",
    "deleted_by deleted_by_token deleted_token_name kept_in",
  ),
  ...columns("told with its field", "project_field", "trashed"),
  ...columns(
    KEPT,
    "field_option",
    "id workspace_id definition_id created_at version",
  ),
  ...columns("order alone is no change", "field_option", "position"),
  ...columns(
    KEPT,
    "project_field",
    "id workspace_id project_id definition_id created_at version",
  ),
  ...columns("order alone is no change", "project_field", "position"),
  ...columns(KEPT, "template", "id workspace_id created_at version format"),
  ...columns(
    "what it was saved from, which never changes",
    "template",
    "kind source_id with_subpages leaves_out with_entries created_by created_by_token",
  ),
  ...columns("follows from the content", "template", "file_kinds"),
};

/** Every column as table.column, and whether a source tells of its changes. */
const settingColumns = (): { name: string; told: boolean }[] =>
  JSON.parse(
    psql(
      "postgres",
      `SELECT json_agg(json_build_object('name', c.relname || '.' || a.attname, 'told', EXISTS (
         SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND t.tgenabled = 'O' AND (t.tgtype & 16) <> 0
            AND p.prosrc ~ 'app\\.write_audit\\('
            AND CASE WHEN cardinality(t.tgattr::int2[]) > 0 THEN a.attnum = ANY (t.tgattr::int2[])
                     WHEN t.tgnargs > 0
                       THEN a.attname = ANY (string_to_array(encode(t.tgargs, 'escape'), '\\000'))
                     ELSE true END)))
         FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relnamespace = 'app'::regnamespace
          AND c.relname IN (${SETTING_TABLES.map((name) => `'${name}'`).join(",")})`,
    ),
  );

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

  it("has a source or a reason for every column of a setting", () => {
    const found = settingColumns();
    expect(
      found.filter(({ name, told }) => !told && !WITHOUT_COLUMN_SOURCE[name]),
      "neither a source nor a reason",
    ).toEqual([]);
    const silent = found.filter(({ told }) => !told).map(({ name }) => name);
    expect(
      Object.keys(WITHOUT_COLUMN_SOURCE).filter(
        (name) => !silent.includes(name),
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
        ...["base_entry_with_trash", "chat_channel"],
      ]),
    );
  });
});
