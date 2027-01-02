import { randomUUID } from "node:crypto";
import { createStorageKey } from "@/lib/storage/key";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// A workspace that has a row in every table that can belong to one, for the test of its deletion for good. Whoever
// adds a table adds its row here.

/** Of both workspaces, so that what is theirs alone must stay. */
export type People = {
  owner: string;
  member: string;
  /** Has left the workspace, and the personal area waits for its end. */
  leaver: string;
};

/** What the triggers of this transaction left for the worker: it would only change the rows, or fail with them. */
const withoutJobs = `DELETE FROM app.job WHERE xmin = pg_current_xact_id()::xid;`;

export function filledWorkspace(
  name: string,
  { owner, member, leaver }: People,
) {
  const known: Record<string, string> = {};
  /** The same id for the same name. */
  const id = (what: string) => (known[what] ??= randomUUID());
  const stored: Record<string, string> = {};
  /** The key under which the storage has a content, the same for the same name. */
  const key = (what: string) => (stored[what] ??= createStorageKey());
  const ws = id("workspace");
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const of = (table: string, where = "true") =>
    `(SELECT id FROM app.${table} WHERE workspace_id = '${ws}' AND ${where} ORDER BY position LIMIT 1)`;
  const sha = "repeat('0', 64)";
  const doc = `'{"type": "doc", "content": []}'`;
  /** An empty document of Yjs, which the worker can read. */
  const noChange = "'\\x0000'";

  /** In the transaction of the versions: the worker takes up every one without a text that it sees. */
  const texts = `INSERT INTO app.file_text (file_id, number, state, content) SELECT file_id, number, 'read', 'Geheimer Plan' FROM app.file_version WHERE workspace_id = '${ws}' ON CONFLICT DO NOTHING;`;

  const people = `
INSERT INTO app.workspace (id, name) VALUES ('${ws}', '${name}');
UPDATE app.workspace_setting SET public_shares = true, board_guests = true WHERE workspace_id = '${ws}';
UPDATE app.workspace_bot_protection SET protection = 'turnstile', site_key = 'site', secret = 'encrypted' WHERE workspace_id = '${ws}';
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES ('${id("role")}', '${ws}', 'custom_${id("role").slice(0, 8)}', 'Lektorat', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${id("role")}', 'project.view');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${owner}', ${role("owner")}), ('${ws}', '${member}', ${role("member")}), ('${ws}', '${leaver}', ${role("member")});
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${id("group")}', '${ws}', 'Gruppe');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES ('${id("group")}', '${ws}', '${member}', true);
INSERT INTO app.invitation (id, email, token_hash, expires_at, invited_by, workspace_id, role_id) VALUES
  ('${id("invitation")}', '${id("invitation")}@qatlas-one.test', '${id("invitation")}', now() + interval '7 days', '${owner}', '${ws}', ${role("member")});
INSERT INTO app.chat_channel (id, workspace_id, kind, name, created_by, deleted_at) VALUES
  ('${id("channel")}', '${ws}', 'private', 'Vertrauliches', '${member}', NULL), ('${id("trashed channel")}', '${ws}', 'open', 'Alte Runde', '${owner}', now());
INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body) VALUES
  ('${id("message")}', '${id("channel")}', 1, 1, '${member}', 'Hallo'), ('${id("trashed message")}', '${id("trashed channel")}', 1, 1, '${owner}', 'Hallo');
INSERT INTO app.chat_thread (id, channel_id, last_position, replies, last_reply_at) VALUES ('${id("message")}', '${id("channel")}', 1, 1, now());
INSERT INTO app.chat_message (id, channel_id, thread_id, thread_position, seq, created_by, body) VALUES
  ('${id("reply")}', '${id("channel")}', '${id("message")}', 1, 2, '${owner}', 'Hallo zurück');
INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id) VALUES ('${id("message")}', '${owner}', '${id("channel")}');
INSERT INTO app.chat_reaction (message_id, emoji, user_id, channel_id) VALUES ('${id("reply")}', '👍', '${member}', '${id("channel")}');
INSERT INTO app.chat_message_link (message_id, kind, target_id, channel_id, place, by_short_id) VALUES ('${id("reply")}', 'page', '${id("page")}', '${id("channel")}', 1, false);
INSERT INTO app.chat_message_mention (message_id, user_id, channel_id) VALUES ('${id("reply")}', '${member}', '${id("channel")}');
INSERT INTO app.file (id, workspace_id, channel_id, name, version) VALUES ('${id("chat file")}', '${ws}', '${id("channel")}', 'Vertraulich.pdf', 1);
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at) VALUES
  ('${id("chat file")}', '${ws}', 1, 'Vertraulich.pdf', 'application/pdf', 4, ${sha}, '${key("chat file")}', 'clean', now());
INSERT INTO app.chat_message_file (file_id, channel_id, message_id, place) VALUES ('${id("chat file")}', '${id("channel")}', '${id("message")}', 1);
INSERT INTO app.template (id, workspace_id, kind, name, format, source_id, with_subpages, created_by) VALUES
  ('${id("template")}', '${ws}', 'page', 'Protokoll', 1, '${id("page")}', true, '${member}');
INSERT INTO app.template_part (template_id, workspace_id, id, kind, parent_id, position, title, format, details, content) VALUES
  ('${id("template")}', '${ws}', '${id("template page")}', 'page', NULL, 0, 'Protokoll', 6, '{}', ${doc}),
  ('${id("template")}', '${ws}', '${id("template subpage")}', 'page', '${id("template page")}', 1, 'Anhang', 6, '{}', ${doc});
INSERT INTO app.built_in_template_off (workspace_id, template_id) VALUES ('${ws}', gen_random_uuid());
INSERT INTO app.workspace_begin (workspace_id, status) VALUES ('${ws}', 'closed');
INSERT INTO app.template_use (id, workspace_id, template_id, kind, name, created_by, status, result, finished_at) VALUES
  ('${id("template use")}', '${ws}', '${id("template")}', 'project', 'Neues Projekt', '${member}', 'done', '{}', now());
INSERT INTO app.file (id, workspace_id, template_id, name, version) VALUES ('${id("template file")}', '${ws}', '${id("template")}', 'Bild.png', 1);
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at) VALUES
  ('${id("template file")}', '${ws}', 1, 'Bild.png', 'image/png', 4, ${sha}, '${key("template file")}', 'clean', now());
${texts}
UPDATE app.chat_head SET last_position = 1, last_seq = 2 WHERE channel_id IN ('${id("channel")}', '${id("trashed channel")}');
INSERT INTO app.chat_channel (id, workspace_id, kind) VALUES ('${id("conversation")}', '${ws}', 'direct');
INSERT INTO app.chat_direct_member (channel_id, workspace_id, user_id, other_id) VALUES
  ('${id("conversation")}', '${ws}', '${owner}', '${member}'), ('${id("conversation")}', '${ws}', '${member}', '${owner}');
INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body) VALUES ('${id("direct message")}', '${id("conversation")}', 1, 1, '${member}', 'Hallo');
UPDATE app.chat_head SET last_position = 1, last_seq = 1 WHERE channel_id = '${id("conversation")}';`;

  const places = `
INSERT INTO app.project (id, workspace_id, name, lead_id) VALUES ('${id("project")}', '${ws}', 'Projekt', NULL), ('${id("trashed project")}', '${ws}', 'Im Papierkorb', NULL);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${id("teamspace")}', '${ws}', 'Handbuch');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${id("base")}', '${ws}', 'Lager');
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${id("area")}', '${ws}', '${member}'), ('${id("left area")}', '${ws}', '${leaver}');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${id("own project")}', '${ws}', 'Eigenes');
UPDATE app.place SET area_id = '${id("area")}' WHERE id = '${id("own project")}';
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${id("project")}', '${ws}', 'project', '${member}', ${role("project_manager")}),
  ('${id("teamspace")}', '${ws}', 'teamspace', '${member}', '${id("role")}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES
  ('${id("project")}', '${ws}', 'project', '${id("group")}', ${role("project_editor")});
INSERT INTO app.chat_channel (id, workspace_id, kind, place_id, name) VALUES ('${id("place channel")}', '${ws}', 'place', '${id("project")}', 'Projekt');
INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id, hidden) VALUES ('${id("place channel")}', '${ws}', '${member}', true);
INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by) VALUES ('${id("trashed project")}', '${ws}', 'project', '${owner}');
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES ('${id("section")}', '${ws}', '${id("project")}', 'Abschnitt', 1);`;

  const files = `
INSERT INTO app.file_folder (id, workspace_id, place_id, parent_id, name) VALUES
  ('${id("folder")}', '${ws}', '${id("project")}', NULL, 'Oben'), ('${id("subfolder")}', '${ws}', '${id("project")}', '${id("folder")}', 'Unten');
INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, base_id, personal_id, folder_id, name, version, deleted_at) VALUES
  ('${id("file")}', '${ws}', '${id("project")}', NULL, NULL, NULL, '${id("subfolder")}', 'Plan.txt', 2, NULL),
  ('${id("trashed file")}', '${ws}', NULL, '${id("teamspace")}', NULL, NULL, NULL, 'Alt.txt', 1, now()),
  ('${id("base file")}', '${ws}', NULL, NULL, '${id("base")}', NULL, NULL, 'Foto.txt', 1, NULL),
  ('${id("own file")}', '${ws}', NULL, NULL, NULL, '${id("area")}', NULL, 'Privat.txt', 1, NULL),
  ('${id("left file")}', '${ws}', NULL, NULL, NULL, '${id("left area")}', NULL, 'Geblieben.txt', 1, NULL);
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at) VALUES
  ${[
    ["file", 1, "first version"],
    ["file", 2, "file"],
    ["trashed file", 1, "trashed file"],
    ["base file", 1, "base file"],
    ["own file", 1, "own file"],
    ["left file", 1, "left file"],
  ]
    .map(
      ([file, number, content]) =>
        `('${id(String(file))}', '${ws}', ${number}, 'Datei.txt', 'text/plain', 1, ${sha}, '${key(String(content))}', 'clean', now())`,
    )
    .join(", ")};
${texts}
INSERT INTO app.file_open (file_id, place_id, in_area, day, day_opens) VALUES ('${id("file")}', '${id("project")}', false, CURRENT_DATE - 1, 1);
INSERT INTO app.place_handover (place_id, at) VALUES ('${id("project")}', now());
INSERT INTO app.file_mention (source, object_id, part, file_id) VALUES ('task', '${id("task")}', '', '${id("file")}') ON CONFLICT DO NOTHING;
INSERT INTO app.file_finding (workspace_id, account_id, threat) VALUES ('${ws}', '${member}', 'Eicar');
INSERT INTO app.file_upload (storage_key, workspace_id, project_id, created_by) VALUES ('${key("broken upload")}', '${ws}', '${id("project")}', '${member}');
INSERT INTO app.personal_export (id, workspace_id, account_id, status, storage_key, size, finished_at) VALUES ('${id("export")}', '${ws}', '${member}', 'ready', '${key("export")}', 1, now());
INSERT INTO app.link_preview (id, workspace_id, url, url_hash, status, pending, title, image_key, image_size, image_sha256, image_type, icon_key, icon_size, icon_sha256, icon_type) VALUES
  ('${id("preview")}', '${ws}', 'https://example.org/', ${sha}, 'ready', false, 'Beispiel', '${key("preview image")}', 1, ${sha}, 'image/png', '${key("preview icon")}', 1, ${sha}, 'image/png');`;

  const tasks = `
INSERT INTO app.task (id, workspace_id, title, description, status_id, type_id, assignee_id, created_by, deleted_at) VALUES
  ('${id("task")}', '${ws}', 'Aufgabe', 'Beschreibung', ${of("task_status")}, ${of("task_type")}, NULL, '${member}', NULL),
  ('${id("subtask")}', '${ws}', 'Unteraufgabe', '', ${of("task_status")}, NULL, NULL, '${member}', NULL),
  ('${id("own task")}', '${ws}', 'Privat', '', ${of("task_status")}, NULL, NULL, '${member}', NULL),
  ('${id("trashed task")}', '${ws}', 'Gelöscht', '', ${of("task_status")}, NULL, NULL, '${member}', now());
INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id) VALUES
  ('${id("task")}', '${id("project")}', '${ws}', '${id("section")}'), ('${id("task")}', '${id("own project")}', '${ws}', NULL),
  ('${id("subtask")}', '${id("project")}', '${ws}', NULL), ('${id("own task")}', '${id("own project")}', '${ws}', NULL),
  ('${id("trashed task")}', '${id("trashed project")}', '${ws}', NULL);
INSERT INTO app.deleted_catalog_entry (id, workspace_id, project_id, name) VALUES ('${id("deleted status")}', '${ws}', '${id("project")}', 'Früher');
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${id("label")}', '${ws}', 'Dringend', 1, 'red');
INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${id("task")}', '${id("label")}', '${ws}');
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES ('${id("subtask")}', '${id("task")}', '${ws}');
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES ('${id("own task")}', '${id("task")}', '${ws}');
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${id("task")}', '${ws}', '${id("project")}', '${id("file")}');
SELECT set_config('buketz.acting_account', '${member}', true);
INSERT INTO app.task_claim (task_id, workspace_id, created_by, expires_at) VALUES ('${id("task")}', '${ws}', '${member}', now() + interval '1 day');
SELECT set_config('buketz.acting_account', '', true);
INSERT INTO app.task_comment (id, task_id, workspace_id, created_by, body) VALUES ('${id("comment")}', '${id("task")}', '${ws}', '${member}', 'Kommentar');
INSERT INTO app.task_history (task_id, workspace_id, field) VALUES ('${id("task")}', '${ws}', 'title');
INSERT INTO app.task_version_actor (task_id, workspace_id, number, position, account_id) SELECT task_id, workspace_id, number, 0, '${member}' FROM app.task_version WHERE task_id = '${id("task")}';
INSERT INTO app.task_description_state (task_id, workspace_id, revision, format, state) VALUES ('${id("task")}', '${ws}', 1, 1, ${noChange});
INSERT INTO app.task_description_head (task_id, workspace_id, revision, text, state_revision) VALUES ('${id("task")}', '${ws}', 2, 'Beschreibung', 1);
INSERT INTO app.task_description_change (task_id, workspace_id, revision, yjs_update, blocks) VALUES ('${id("task")}', '${ws}', 2, ${noChange}, '{}');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${id("definition")}', '${ws}', 'Kunde', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES ('${id("option")}', '${ws}', '${id("definition")}', 'Musterfirma', 'red', 1);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES ('${ws}', '${id("project")}', '${id("definition")}', 'task', 1);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, option_id) VALUES ('${ws}', '${id("definition")}', 'single_select', '${id("task")}', '${id("option")}');
INSERT INTO app.task_import (id, workspace_id, project_id, created_by, source, format_version, task_count, comment_count) VALUES ('${id("task import")}', '${ws}', '${id("project")}', '${member}', 'alt', 1, 1, 0);
INSERT INTO app.task_import_item (import_id, workspace_id, number, data) VALUES ('${id("task import")}', '${ws}', 1, '{}');
INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id) VALUES ('${ws}', '${id("project")}', 'alt', '1', '${id("task")}');
INSERT INTO app.deadline_told (task_id, account_id, kind, deadline) VALUES ('${id("task")}', '${member}', 'tomorrow', '2026-01-01');
INSERT INTO app.saved_view (workspace_id, project_id, name, presentation, options, position) VALUES ('${ws}', '${id("project")}', 'Ansicht', 'list', '{}', 1);
INSERT INTO app.project_list_view (workspace_id, created_by, name, presentation, options, position) VALUES ('${ws}', '${member}', 'Projekte', 'table', '{}', 1);
INSERT INTO app.workspace_view (workspace_id, created_by, kind, name, options, position) VALUES ('${ws}', '${member}', 'tasks', 'Meine', '{}', 1);`;

  const pages = `
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${id("page type")}', '${ws}', 'Protokoll', 1);
INSERT INTO app.page (id, workspace_id, place_id, parent_id, title, type_id, position, created_by, deleted_at) VALUES
  ('${id("page")}', '${ws}', '${id("teamspace")}', NULL, 'Seite', ${of("page_type")}, 1, '${member}', NULL),
  ('${id("locked page")}', '${ws}', '${id("teamspace")}', '${id("page")}', 'Gesperrt', ${of("page_type")}, 1, '${member}', NULL),
  ('${id("own page")}', '${ws}', '${id("area")}', NULL, 'Privat', ${of("page_type")}, 1, '${member}', NULL),
  ('${id("left page")}', '${ws}', '${id("left area")}', NULL, 'Geblieben', ${of("page_type")}, 1, '${leaver}', NULL),
  ('${id("trashed page")}', '${ws}', '${id("project")}', NULL, 'Gelöscht', ${of("page_type")}, 1, '${member}', now());
INSERT INTO app.page_label (page_id, label_id, workspace_id) VALUES ('${id("page")}', '${id("label")}', '${ws}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, n, title, type_id, 'Inhalt' FROM app.page, generate_series(1, 2) n WHERE workspace_id = '${ws}';
INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id) VALUES ('${id("page")}', '${ws}', 1, 0, '${member}');
INSERT INTO app.page_state (page_id, workspace_id, revision, format, state) VALUES ('${id("page")}', '${ws}', 1, 1, ${noChange}), ('${id("locked page")}', '${ws}', 1, 1, ${noChange});
UPDATE app.page_head SET revision = 2, state_revision = 1 WHERE page_id IN ('${id("page")}', '${id("locked page")}');
INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks) VALUES ('${id("page")}', '${ws}', 2, ${noChange}, '{}'), ('${id("locked page")}', '${ws}', 2, ${noChange}, '{}');
INSERT INTO app.page_content (page_id, workspace_id, revision, content) VALUES ('${id("page")}', '${ws}', 2, ${doc});
INSERT INTO app.page_reference (page_id, workspace_id, block_id, target_task_id) VALUES ('${id("page")}', '${ws}', 'b', '${id("task")}');
INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id) VALUES ('${id("page")}', '${ws}', 'b', '${id("trashed file")}');
INSERT INTO app.page_base_usage (page_id, workspace_id, base_id) VALUES ('${id("page")}', '${ws}', '${id("base")}');
INSERT INTO app.page_notified (page_id, revision) VALUES ('${id("page")}', 2);
INSERT INTO app.page_review (page_id, workspace_id, days, since, due_on, responsible_id, told_soon, told_due) VALUES ('${id("page")}', '${ws}', 7, '2026-01-01', '2026-01-08', '${member}', true, true);
INSERT INTO app.page_departure (page_id, workspace_id, left_at, place_id, guarded) VALUES ('${id("page")}', '${ws}', now(), '${id("project")}', true);
INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id) VALUES ('${id("page share")}', '${id("own page")}', '${id("area")}', '${ws}', '${owner}', ${role("project_viewer")});
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source) VALUES ('${id("page import")}', '${ws}', '${id("teamspace")}', '${member}', 'alt');
INSERT INTO app.page_import_item (import_id, workspace_id, number, kind, path, title) VALUES ('${id("page import")}', '${ws}', 1, 'page', 'a.md', 'A');
INSERT INTO app.page_import_content (storage_key, import_id, workspace_id, path, size, sha256) VALUES ('${key("page import")}', '${id("page import")}', '${ws}', 'a.md', 1, ${sha});
INSERT INTO app.page_import_origin (workspace_id, place_id, source, kind, path, page_id, title) VALUES ('${ws}', '${id("teamspace")}', 'alt', 'page', 'a.md', '${id("page")}', 'A');
INSERT INTO app.page_import_source (workspace_id, place_id, source, strips_root) VALUES ('${ws}', '${id("teamspace")}', 'alt', false);
INSERT INTO app.object_link (workspace_id, source_page_id, target_task_id) VALUES ('${ws}', '${id("page")}', '${id("task")}');
INSERT INTO app.task_reference (task_id, workspace_id, target_page_id) VALUES ('${id("task")}', '${ws}', '${id("page")}');
INSERT INTO app.mention_count (page_id, revision) VALUES ('${id("page")}', 1) ON CONFLICT DO NOTHING;
INSERT INTO app.watch (account_id, page_id, state) VALUES ('${member}', '${id("page")}', 'watching');
INSERT INTO app.symbol (workspace_id, project_id, page_id) VALUES ('${ws}', '${id("project")}', NULL), ('${ws}', NULL, '${id("locked page")}');
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state) VALUES ('${id("image")}', '${id("project")}', 'image/png', 1, ${sha}, ${noChange}, 'clean');
UPDATE app.symbol SET image_id = '${id("image")}', shows_image = true WHERE id = '${id("project")}';
INSERT INTO app.instructions (workspace_id, project_id) VALUES ('${ws}', NULL), ('${ws}', '${id("project")}');
UPDATE app.instructions SET text = 'Kurz' WHERE workspace_id = '${ws}';`;

  const boards = `
INSERT INTO app.board (id, workspace_id, place_id, name, deleted_at) VALUES ('${id("board")}', '${ws}', '${id("teamspace")}', 'Skizze', NULL), ('${id("trashed board")}', '${ws}', '${id("project")}', 'Gelöscht', now());
INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state) VALUES ('${id("board")}', '${ws}', 1, 1, 1, ${noChange});
INSERT INTO app.board_change (board_id, workspace_id, revision, yjs_update, elements) VALUES ('${id("board")}', '${ws}', 2, ${noChange}, '{}');
INSERT INTO app.board_content (board_id, workspace_id, revision, body) VALUES ('${id("board")}', '${ws}', 2, 'Kasten');
INSERT INTO app.board_version (board_id, workspace_id, number, board_name, background, grid_enabled, reason, name, revision, format, elements) VALUES ('${id("board")}', '${ws}', 1, 'Skizze', '#ffffff', false, 'requested', 'Stand', 1, 1, '[]');
INSERT INTO app.board_version_actor (board_id, workspace_id, number, position, account_id) VALUES ('${id("board")}', '${ws}', 1, 0, '${member}');
INSERT INTO app.board_file_usage (board_id, workspace_id, element_id, file_id, shows) VALUES ('${id("board")}', '${ws}', 'e', '${id("file")}', true);
INSERT INTO app.board_reference (board_id, workspace_id, element_id, target_page_id) VALUES ('${id("board")}', '${ws}', 'e', '${id("page")}');
INSERT INTO app.board_guest_link (id, workspace_id, place_id, board_id, secret_hash) VALUES ('${id("guest link")}', '${ws}', '${id("teamspace")}', '${id("board")}', encode(sha256('${id("guest link")}'), 'hex'));
INSERT INTO app.board_guest (id, link_id, session_hash, name, expires_at) VALUES ('${id("board guest")}', '${id("guest link")}', encode(sha256('${id("board guest")}'), 'hex'), 'Gast', now() + interval '1 day');
INSERT INTO app.board_guest_client (board_id, client_id, guest_id) VALUES ('${id("board")}', 1, '${id("board guest")}');
INSERT INTO app.board_guest_file (file_id, workspace_id, board_id, guest_id, guest_name) VALUES ('${id("file")}', '${ws}', '${id("board")}', '${id("board guest")}', 'Gast');
INSERT INTO app.board_guest_removed_file (board_id, file_id, guest_id) VALUES ('${id("board")}', '${id("file")}', '${id("board guest")}');
INSERT INTO app.object_departure (board_id, workspace_id, left_at, place_id, guarded) VALUES ('${id("board")}', '${ws}', now(), '${id("project")}', true);`;

  const inBase = `'${ws}', '${id("base")}'`;
  const inTable = `${inBase}, '${id("table")}'`;
  const bases = `
INSERT INTO app.base_table_with_trash (id, workspace_id, base_id, name, position, deleted_at) VALUES
  ('${id("table")}', ${inBase}, 'Artikel', 1, NULL), ('${id("trashed table")}', ${inBase}, 'Gelöscht', 2, now());
INSERT INTO app.base_field_with_trash (id, workspace_id, base_id, table_id, name, type, position, multiple, link_field_id) VALUES
  ('${id("name field")}', ${inTable}, 'Name', 'text', 1, NULL, NULL), ('${id("choice field")}', ${inTable}, 'Farbe', 'single_select', 2, NULL, NULL),
  ('${id("link field")}', ${inTable}, 'Aufgaben', 'link', 3, true, NULL), ('${id("lookup field")}', ${inTable}, 'Wert', 'lookup', 4, NULL, '${id("link field")}'),
  ('${id("formula field")}', ${inTable}, 'Formel', 'formula', 5, NULL, NULL), ('${id("button field")}', ${inTable}, 'Knopf', 'button', 6, NULL, NULL);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position) VALUES ('${id("choice")}', ${inTable}, '${id("choice field")}', 'Rot', 'red', 1);
INSERT INTO app.base_link_with_trash (field_id, workspace_id, base_id, table_id, target_kind) VALUES ('${id("link field")}', ${inTable}, 'task');
INSERT INTO app.base_lookup_with_trash (field_id, workspace_id, base_id, table_id, aggregation) VALUES ('${id("lookup field")}', ${inTable}, 'count');
INSERT INTO app.base_formula_with_trash (field_id, workspace_id, base_id, table_id, source, stored, bases) VALUES ('${id("formula field")}', ${inTable}, '1', false, '{}');
INSERT INTO app.base_formula_use (field_id, used_field_id) VALUES ('${id("formula field")}', '${id("name field")}');
INSERT INTO app.base_button (field_id, workspace_id, base_id, table_id, label) VALUES ('${id("button field")}', ${inTable}, 'Los');
INSERT INTO app.base_conversion (field_id, workspace_id, base_id, table_id, from_type, options, total, may_empty, account_id) VALUES ('${id("name field")}', ${inTable}, 'number', '{}', 1, 0, '${member}');
INSERT INTO app.base_entry_with_trash (id, workspace_id, base_id, table_id, doc, position, deleted_at) VALUES
  ('${id("entry")}', ${inTable}, '{"${id("name field")}": "Schraube"}', 1, NULL), ('${id("trashed entry")}', ${inTable}, '{}', 2, now());
INSERT INTO app.base_entry_link_with_trash (field_id, base_id, entry_id, position, target_position, target_task_id) VALUES ('${id("link field")}', '${id("base")}', '${id("entry")}', 1, 1, '${id("task")}');
INSERT INTO app.base_entry_description (entry_id, workspace_id, base_id, text) VALUES ('${id("entry")}', ${inBase}, 'Beschreibung');
INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, file_id, position) VALUES (${inBase}, '${id("entry")}', '${id("base file")}', 1);
INSERT INTO app.base_entry_mention (entry_id, account_id, created_by) VALUES ('${id("entry")}', '${member}', '${owner}');
INSERT INTO app.base_entry_reference (entry_id, workspace_id, target_page_id) VALUES ('${id("entry")}', '${ws}', '${id("page")}');
INSERT INTO app.base_comment (id, entry_id, base_id, workspace_id, created_by, body) VALUES ('${id("base comment")}', '${id("entry")}', '${id("base")}', '${ws}', '${member}', 'Kommentar');
INSERT INTO app.base_history_line (id, workspace_id, base_id, table_id, kind, actor) VALUES ('${id("line")}', ${inTable}, 'edit', '${member}');
INSERT INTO app.base_history_part (line_id, operation_id, base_id, table_id, changes, created, changed, deleted, restored, fields) VALUES ('${id("line")}', '${id("operation")}', '${id("base")}', '${id("table")}', 1, 0, 1, 0, 0, '{}');
INSERT INTO app.base_history_change (entry_id, operation_id, line_id, table_id, kind, counted, before, after, changed_at) VALUES ('${id("entry")}', '${id("operation")}', '${id("line")}', '${id("table")}', 'changed', true, '{"${id("name field")}": "Nagel"}', '{"${id("name field")}": "Schraube"}', now());
INSERT INTO app.base_undo (id, workspace_id, base_id, line_id, up_to, unfinished, gone, status) VALUES ('${id("undo")}', ${inBase}, '${id("line")}', 1, '{}', 0, 'done');
INSERT INTO app.base_undo_entry (undo_id, n, entry_id, table_id, is_new, has_links) VALUES ('${id("undo")}', 1, '${id("entry")}', '${id("table")}', false, false);
INSERT INTO app.base_view (id, workspace_id, base_id, table_id, name, presentation, options, position) VALUES ('${id("base view")}', ${inTable}, 'Alle', 'table', '{}', 1);
INSERT INTO app.base_page_view (workspace_id, base_id, table_id, page_id, presentation, options) VALUES (${inTable}, '${id("locked page")}', 'table', '{}');
INSERT INTO app.base_page_form (workspace_id, base_id, table_id, page_id, settings) VALUES (${inTable}, '${id("locked page")}', '{"fields": []}');
INSERT INTO app.base_diagram_position (workspace_id, base_id, table_id, x, y) VALUES (${inTable}, 1, 1);
INSERT INTO app.base_app (id, workspace_id, base_id, name, position) VALUES ('${id("app")}', ${inBase}, 'App', 1);
INSERT INTO app.base_app_address (address, app_id, workspace_id, base_id) VALUES ('app-${ws}', '${id("app")}', ${inBase});
INSERT INTO app.base_app_draft (id, workspace_id, base_id, document) VALUES ('${id("app")}', ${inBase}, '{}');
INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown) VALUES ('${id("app")}', ${inBase}, 1, '{}', '{}', '[]');
INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by) VALUES ('${id("app")}', ${inBase}, '${owner}');
INSERT INTO app.base_app_bot_protection (app_id, workspace_id, base_id, always_at_sign_in) VALUES ('${id("app")}', ${inBase}, true);
INSERT INTO app.base_app_edit_link (secret_hash, app_id, page_id, block_id, entry_id, expires_at) VALUES (encode(sha256('${id("app")}'), 'hex'), '${id("app")}', 'p', 'b', '${id("entry")}', now() + interval '9 days');
INSERT INTO app.base_app_entry_count (app_id, workspace_id, base_id, day, entries) VALUES ('${id("app")}', ${inBase}, '2099-01-01', 1);
INSERT INTO app.base_entry_without_account (entry_id, workspace_id, base_id, table_id, app_id) VALUES ('${id("entry")}', ${inBase}, '${id("table")}', '${id("app")}');
INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level) VALUES ('${id("app access")}', ${inBase}, '${id("app")}', '${owner}', 'view');
INSERT INTO app.base_import (id, workspace_id, base_id, created_by, source, format) VALUES ('${id("base import")}', ${inBase}, '${member}', 'alt', 'csv');
INSERT INTO app.base_import_content (storage_key, import_id, workspace_id, size, sha256) VALUES ('${key("base import")}', '${id("base import")}', '${ws}', 1, ${sha});
INSERT INTO app.base_import_item (import_id, workspace_id, number, origin_table, origin_id, title, data) VALUES ('${id("base import")}', '${ws}', 1, 't', '1', 'Schraube', '{}');
INSERT INTO app.base_import_link (import_id, workspace_id, field, from_id, to_id, position) VALUES ('${id("base import")}', '${ws}', 1, '1', '2', 1);
INSERT INTO app.base_import_origin (workspace_id, base_id, source, kind, origin_table, origin_id, entry_id) VALUES (${inBase}, 'alt', 'entry', 't', '1', '${id("entry")}');
INSERT INTO app.base_import_source (workspace_id, base_id, source) VALUES (${inBase}, 'alt');`;

  const around = `
UPDATE app.page SET protection = 'locked' WHERE id = '${id("locked page")}';
INSERT INTO app.page_editor (page_id, workspace_id, user_id) VALUES ('${id("page")}', '${ws}', '${owner}');
UPDATE app.page SET restricted = true WHERE id = '${id("page")}';
INSERT INTO app.base_editor (base_id, workspace_id, user_id) VALUES ('${id("base")}', '${ws}', '${owner}');
UPDATE app.base SET restricted = true WHERE id = '${id("base")}';
INSERT INTO app.public_share (id, workspace_id, place_id, token) VALUES ('${id("public share")}', '${ws}', '${id("teamspace")}', '${id("public share")}');
INSERT INTO app.public_domain (id, workspace_id, share_id, hostname, proof, verified_at, seen_at, checked_at) VALUES ('${id("domain")}', '${ws}', '${id("public share")}', 'd-${ws}.example.com', 'proof-0123456789-abcdefghij', now(), now(), now());
INSERT INTO app.public_base (id, workspace_id, share_id, place_id, page_id, base_id, table_id, definition, print, created_by) VALUES
  ('${id("public base")}', '${ws}', '${id("public share")}', '${id("teamspace")}', '${id("page")}', '${id("base")}', '${id("table")}', '{}', '', '${owner}');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS}) VALUES ('${id("automation")}', '${ws}', '${id("project")}', '${member}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: null } })});
INSERT INTO app.automation_version (automation_id, workspace_id, number, document) SELECT id, workspace_id, 2, published FROM app.automation WHERE id = '${id("automation")}';
INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, finished_at) VALUES ('${id("automation")}', '${ws}', 'task', '${id("task")}', 'day:2026-01-01', now(), 'done', now());
INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret) VALUES ('${id("webhook")}', '${ws}', '${id("project")}', '${member}', 'https://example.org/', '{task.created}', '${id("webhook")}');
INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, status) VALUES ('${id("webhook")}', '${ws}', 'task.created', 'delivered');
INSERT INTO app.inspection_setting (workspace_id, key, value) VALUES ('${ws}', 'keep_months', 'unlimited');
INSERT INTO app.inspection (id, workspace_id, area_id, member_id, account_id, reason, state, notify, opened_at) VALUES ('${id("inspection")}', '${ws}', '${id("area")}', '${member}', '${owner}', 'Übergabe', 'open', 'after_end', now());
INSERT INTO app.inspection_event (id, workspace_id, inspection_id, kind, account_id, logged_at) VALUES ('${id("inspection event")}', '${ws}', '${id("inspection")}', 'opened', '${owner}', now());
INSERT INTO app.notification (id, account_id, event, events, task_id, actor_id) VALUES ('${id("notification")}', '${member}', 'comment', '{comment}', '${id("task")}', '${owner}');
INSERT INTO app.notification (id, account_id, event, events, review_page_id, review_due_on, review_kind, review_stands_in) VALUES ('${id("review notification")}', '${member}', 'page_review', '{page_review}', '${id("page")}', '2026-01-08', 'due', false);
INSERT INTO app.notification (id, account_id, event, events, workspace_id, deadline_day) VALUES ('${id("deadline notification")}', '${member}', 'deadline_near', '{deadline_near}', '${ws}', '2026-01-01');
INSERT INTO app.notification_task (notification_id, account_id, task_id, kind) VALUES ('${id("deadline notification")}', '${member}', '${id("task")}', 'tomorrow');
INSERT INTO app.notification (id, account_id, event, events, actor_id, chat_channel_id, chat_thread_id, chat_message_id, chat_from, chat_position)
  VALUES ('${id("chat notification")}', '${member}', 'chat_mention', '{chat_mention}', '${owner}', '${id("channel")}', '${id("message")}', '${id("reply")}', 1, 1);
INSERT INTO app.search_synonym (workspace_id, terms) VALUES ('${ws}', '{Schraube,Bolzen}');
INSERT INTO app.search_word (workspace_id, word) VALUES ('${ws}', 'seltenes') ON CONFLICT DO NOTHING;
INSERT INTO app.search_section (object_id, kind, starts, headings) VALUES ('${id("page")}', 'page', '{1}', '{Kapitel}') ON CONFLICT DO NOTHING;
INSERT INTO app.search_waiting_entry (entry_id) VALUES ('${id("entry")}') ON CONFLICT DO NOTHING;
INSERT INTO app.purged (id, workspace_id) VALUES ('${id("purged page")}', '${ws}');
WITH entry AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id, channel, object_kind, is_final, objects, at)
  VALUES ('${id("audit line")}', '${id("audit key")}', true, '${ws}', 'deleted', '${id("project")}', 'person', '${member}', 'app', 'task', false, 1, now()) RETURNING id)
INSERT INTO app.audit_item (entry_id, workspace_id, place_id, object_id, title, title_id) SELECT id, '${ws}', '${id("project")}', '${id("trashed task")}', 'Gelöscht', '${id("trashed task")}' FROM entry;
INSERT INTO app.audit_alert (id, workspace_id, series, action, actor, account_id, started_at, ended_at, contents, told_contents)
  VALUES ('${id("audit alert")}', '${ws}', '${id("audit series")}', 'deleted', 'person', '${member}', now(), now(), 20, 20);
INSERT INTO app.audit_alert_line (alert_id, line_id, place_id, contents) VALUES ('${id("audit alert")}', '${id("audit line")}', '${id("project")}', 20);
INSERT INTO app.notification (id, account_id, event, events, workspace_id, audit_series) VALUES ('${id("audit notification")}', '${owner}', 'mass_action', '{mass_action}', '${ws}', '${id("audit series")}');
INSERT INTO app.workspace_usage (workspace_id, calculated_at, members, guests, projects, archived_projects, pages, places_bytes, trash_bytes, other_bytes, weekly_at, first_day, last_day)
  VALUES ('${ws}', now(), 3, 0, 1, 0, 1, 1, 1, 1, now(), '2026-01-01', '2026-01-07') ON CONFLICT DO NOTHING;
INSERT INTO app.workspace_usage_place (place_id, workspace_id, bytes) VALUES ('${id("project")}', '${ws}', 1) ON CONFLICT DO NOTHING;
INSERT INTO app.workspace_storage_limit (workspace_id, max_bytes) VALUES ('${ws}', 1073741824);`;

  // As its owner: a token of an agent names whoever created it.
  const agents = `
SELECT set_config('buketz.acting_account', '${owner}', true);
INSERT INTO app.auth_user (id, name, email, email_verified, is_agent) VALUES ('${id("agent account")}', 'Martina', 'agent:${id("agent account")}', false, true);
INSERT INTO app.agent (id, user_id, workspace_id, responsible_id, name) VALUES ('${id("agent")}', '${id("agent account")}', '${ws}', '${member}', 'Martina');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws}', '${id("agent account")}', ${role("guest")});
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${id("project")}', '${ws}', 'project', '${id("agent account")}', ${role("project_editor")});
INSERT INTO app.project_agent (project_id, agent_id) VALUES ('${id("project")}', '${id("agent")}');
INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, manages, invited) VALUES ('${id("channel")}', '${ws}', '${id("agent account")}', false, true);
INSERT INTO app.chat_thread_agent (thread_id, agent_id, channel_id) VALUES ('${id("message")}', '${id("agent")}', '${id("channel")}');
INSERT INTO app.chat_mentioned_agent (message_id, agent_id, channel_id) VALUES ('${id("message")}', '${id("agent")}', '${id("channel")}');
INSERT INTO app.chat_inbox_entry (message_id, agent_id, workspace_id, channel_id) VALUES ('${id("message")}', '${id("agent")}', '${ws}', '${id("channel")}');
INSERT INTO app.chat_agent_seen (agent_id, seen_at) VALUES ('${id("agent")}', now());
INSERT INTO app.chat_channel (id, workspace_id, kind) VALUES ('${id("agent conversation")}', '${ws}', 'agent');
INSERT INTO app.chat_with_agent (channel_id, workspace_id, user_id, agent_id) VALUES ('${id("agent conversation")}', '${ws}', '${member}', '${id("agent")}');
INSERT INTO app.api_token (id, user_id, agent_id, name, token_hash, prefix, workspace_ids, project_ids, excludes_personal, issued_by, follows_agent)
  VALUES ('${id("agent token")}', '${id("agent account")}', '${id("agent")}', 'Server', '${id("agent token")}', '', '{}', '{${id("project")}}', true, '${owner}', true);
INSERT INTO app.token_expiry_told (token_id, expires_at) VALUES ('${id("agent token")}', now());
INSERT INTO app.audit_alert_mute (workspace_id, token_id, action) VALUES ('${ws}', '${id("agent token")}', 'exported');
INSERT INTO app.idempotency_key (account_id, token_id, key, request_hash) VALUES ('${id("agent account")}', '${id("agent token")}', 'eins', 'h');
UPDATE app.task SET agent_id = '${id("agent")}' WHERE id = '${id("task")}';
SELECT set_config('buketz.acting_account', '', true);`;

  // Last, because the membership ends with it and nothing is added to the area any more.
  const departure = `DELETE FROM app.workspace_member WHERE workspace_id = '${ws}' AND user_id = '${leaver}';`;

  return {
    id: ws,
    ids: known,
    keys: stored,
    sql: [
      people,
      places,
      files,
      tasks,
      pages,
      boards,
      bases,
      around,
      agents,
      departure,
    ]
      .map((part) => `BEGIN;${part}\n${withoutJobs}\nCOMMIT;`)
      .join("\n"),
  };
}
export type Filled = ReturnType<typeof filledWorkspace>;
