// Fills a throwaway database with synthetic data and measures the main ways to read.
//
//   npx esbuild tests/load/measure.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | fill-files | fill-trash | fill-bases | measure | explain | change-bases
//
// fill makes MEASURE_OBJECTS tasks and as many pages, by default 200000. fill-files adds 20000 files with
// 50000 characters of text each to a filled database, fill-trash 15000 deleted tasks and 5000 deleted
// pages, both in a workspace of their own, so that the other cases find the same as before. fill-bases adds
// a table with MEASURE_ENTRIES entries, by default 100000, to the places of fill, and change-bases measures
// what concerns all of them. measure then has the cases for them too, "measure <text>" only those with this
// text in their name.
//
// There is no default database. fill refuses one that holds accounts, the others one that fill
// did not fill.
import { createHash } from "node:crypto";
import { Client } from "pg";
import { getNextTask } from "@/lib/agent-work";
import { PAGE_CORE_FIELDS } from "@/lib/api/endpoints/projektwissen";
import type { Actor } from "@/lib/auth/actor";
import { closePool, withActingAccount } from "@/lib/db";
import { listPages } from "@/lib/pages";
import {
  countProjectGroups,
  getProjectChoices,
  getWorkspaceProjects,
  listProjectGroups,
  listProjectsPage,
  type ProjectGrouping,
  type ProjectOrder,
} from "@/lib/projects";
import { search, type SearchFilter } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import {
  TASK_FIELDS,
  countWorkspaceTaskGroups,
  listHistory,
  listTasksPage,
  listWorkspaceTasksPage,
  type ListField,
  type TaskCursor,
  type TaskField,
  type TaskOrder,
  type WorkspaceTaskFilter,
  type WorkspaceTaskGrouping,
} from "@/lib/tasks";
import { baseCases, changeBases, fillBases } from "./measure-bases";

const RUNS = 21;
const MARKER = "qatlas-one load measurement";
const OBJECTS = Number(process.env.MEASURE_OBJECTS ?? 200_000);

// Entry by entry they take many times as long as at once. As in the migrations.
const DROP_SEARCH_INDEXES = `DROP INDEX app.search_entry_words_idx, app.search_plain_pairs_idx;`;
const CREATE_SEARCH_INDEXES = `SET LOCAL maintenance_work_mem = '1GB';
CREATE INDEX search_entry_words_idx ON app.search_entry USING gin (words) WITH (gin_pending_list_limit = 512);
CREATE INDEX search_plain_pairs_idx ON app.search_plain USING gin (app.search_pairs(plain))
  WITH (gin_pending_list_limit = 512);
ALTER INDEX app.search_plain_pairs_idx ALTER COLUMN 1 SET STATISTICS 0;`;

// Ids are hashes of a kind and a number, so that every run works on the same data.
const FILL = `
BEGIN;
SET session_replication_role = replica;
CREATE FUNCTION pg_temp.id(kind text, n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT overlay(overlay(md5(kind || n) placing '4' from 13) placing '8' from 17)::uuid $$;
-- Even over 0 to 1 and the same in every run.
CREATE FUNCTION pg_temp.pick(kind text, n bigint) RETURNS float8 LANGUAGE sql IMMUTABLE
  AS $$ SELECT (hashtextextended(kind || n, 0) & 1048575) / 1048576.0 $$;
CREATE FUNCTION pg_temp.block(type text, id text, words text) RETURNS jsonb LANGUAGE sql IMMUTABLE
  AS $$ SELECT jsonb_build_object('type', type, 'attrs', jsonb_build_object('id', id, 'level', 1),
                 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', words))) $$;
-- One of 30000 made-up words, the lower its number the more frequent in the texts: the first is in
-- about every fifth, one of the rare ones in about a hundred of all.
CREATE TEMP TABLE word AS
  SELECT n, s[1 + n % 30] || s[1 + n / 30 % 30] || CASE WHEN n >= 900 THEN s[1 + n / 900 % 30] ELSE '' END
         || CASE WHEN n >= 27000 THEN 'x' ELSE '' END || (ARRAY['', 'ung', 'en', 'er', 'e', 'keit', 's'])[1 + n % 7] AS word
    FROM generate_series(0, 30000) n,
         string_to_array('ba rech ver auf ga lei stro mi ten kun de pla nor sche wi lu ange bot pro jek fa zie hö rü kla tra bel um satz gro', ' ') s;
SET LOCAL work_mem = '256MB';
CREATE TEMP TABLE text AS
  SELECT p.n, string_agg(w.word, ' ' ORDER BY k) AS words
    FROM (SELECT n, k, floor(50 * power(601.0::float8, pg_temp.pick('word', n * 1000 + k)) - 50)::int AS number
            FROM generate_series(1, ${OBJECTS}) n, generate_series(1, 10 + n % 141) k) p
    JOIN pg_temp.word w ON w.n = p.number
   GROUP BY p.n;
CREATE UNIQUE INDEX ON pg_temp.text (n);

INSERT INTO app.auth_user (id, name, email, email_verified)
  SELECT pg_temp.id('account', n), 'Account ' || n, 'load-' || n || '@measure.test', true
    FROM generate_series(1, 203) n;
INSERT INTO app.workspace (id, name) VALUES (pg_temp.id('workspace', 1), '${MARKER}');
-- The triggers that give these to a project are off.
INSERT INTO app.status_list (id, workspace_id, name) VALUES (pg_temp.id('status list', 1), pg_temp.id('workspace', 1), 'Standard');
INSERT INTO app.type_list (id, workspace_id, name) VALUES (pg_temp.id('type list', 1), pg_temp.id('workspace', 1), 'Standard');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT pg_temp.id('workspace', 1), u.id, r.id FROM app.auth_user u, app.role r
   WHERE r.workspace_id IS NULL AND r.key = 'member';
INSERT INTO app.project_status (id, workspace_id, name, position, color)
  SELECT pg_temp.id('project status', n), pg_temp.id('workspace', 1), 'State ' || n, n, 'gray'
    FROM generate_series(1, 4) n;
-- A tenth is without a status, a lead or a target each. The lead is one of the members below.
INSERT INTO app.project (id, workspace_id, name, code, status_id, lead_id, target_date,
                         status_list_id, status_list_owner_id, type_list_id, type_list_owner_id)
  SELECT pg_temp.id('place', n), pg_temp.id('workspace', 1), 'Project ' || n, 'P' || to_char(n, 'FM0000'),
         CASE WHEN n % 10 <> 0 THEN pg_temp.id('project status', 1 + n % 4) END,
         CASE WHEN n % 10 <> 1 THEN pg_temp.id('account', 3 + (n * 7 + 61) % 198) END,
         CASE WHEN n % 10 <> 2 THEN DATE '2026-01-01' + (n % 700) END,
         pg_temp.id('status list', 1), pg_temp.id('workspace', 1), pg_temp.id('type list', 1), pg_temp.id('workspace', 1)
    FROM generate_series(1, 2000) n;
INSERT INTO app.project_code (project_id, code, workspace_id) SELECT id, code, workspace_id FROM app.project;
INSERT INTO app.place (id, workspace_id, kind) SELECT id, workspace_id, 'project' FROM app.project;
-- Account 1 is in all places, account 2 in five, the others make up three members per place.
INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id)
  SELECT pg_temp.id('place', m.place), pg_temp.id('workspace', 1), pg_temp.id('account', m.account), r.id
    FROM (SELECT place, 1 AS account FROM generate_series(1, 2000) place
          UNION SELECT place, 2 FROM unnest(ARRAY[1, 500, 1000, 1500, 2000]) place
          UNION SELECT place, 3 + (place * 7 + k * 61) % 198
            FROM generate_series(1, 2000) place, generate_series(1, 3) k) m, app.role r
   WHERE r.workspace_id IS NULL AND r.key = 'project_editor';
-- Account 203 sees all places without their history.
INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id)
  SELECT pg_temp.id('place', n), pg_temp.id('workspace', 1), pg_temp.id('account', 203), r.id
    FROM generate_series(1, 2000) n, app.role r WHERE r.workspace_id IS NULL AND r.key = 'project_viewer';
-- 300 groups with a role in every place, two per place. Accounts 3 to 200 are in 25 of them each.
-- Account 201 reaches five places and account 202 all of them, both only through groups.
INSERT INTO app.account_group (id, workspace_id, name)
  SELECT pg_temp.id('group', n), pg_temp.id('workspace', 1), 'Group ' || n FROM generate_series(1, 301) n;
INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  SELECT DISTINCT pg_temp.id('group', 1 + (n * 7 + k * 11) % 300), pg_temp.id('workspace', 1), pg_temp.id('account', n)
    FROM generate_series(3, 200) n, generate_series(1, 25) k
  UNION ALL SELECT pg_temp.id('group', n), pg_temp.id('workspace', 1), pg_temp.id('account', 202)
    FROM generate_series(1, 300) n
  UNION ALL SELECT pg_temp.id('group', 301), pg_temp.id('workspace', 1), pg_temp.id('account', 201);
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  SELECT pg_temp.id('place', m.place), pg_temp.id('workspace', 1), 'project', pg_temp.id('group', m.number), r.id
    FROM (SELECT place, 1 + place % 300 AS number FROM generate_series(1, 2000) place
          UNION SELECT place, 1 + (place * 7 + 150) % 300 FROM generate_series(1, 2000) place
          UNION SELECT place, 301 FROM unnest(ARRAY[1, 500, 1000, 1500, 2000]) place) m, app.role r
   WHERE r.workspace_id IS NULL AND r.key = 'project_editor';
INSERT INTO app.agent (id, user_id, name) VALUES
  (pg_temp.id('agent', 1), pg_temp.id('account', 1), 'whole workspace'),
  (pg_temp.id('agent', 2), pg_temp.id('account', 202), 'whole workspace');
INSERT INTO app.api_token (id, agent_id, user_id, name, label, token_hash, prefix, workspace_ids, project_ids) VALUES
  (pg_temp.id('token', 1), pg_temp.id('agent', 1), pg_temp.id('account', 1), 'whole workspace', 'whole workspace',
   'load-1', 'x', ARRAY[pg_temp.id('workspace', 1)], '{}'),
  (pg_temp.id('token', 2), pg_temp.id('agent', 2), pg_temp.id('account', 202), 'whole workspace', 'whole workspace',
   'load-2', 'x', ARRAY[pg_temp.id('workspace', 1)], '{}');

INSERT INTO app.task_status (id, workspace_id, list_id, name, position, color, category)
  SELECT pg_temp.id('status', n), pg_temp.id('workspace', 1), pg_temp.id('status list', 1), 'Status ' || n, n, 'blue',
         (ARRAY['open', 'open', 'open', 'done', 'discarded'])[n] FROM generate_series(1, 5) n;
INSERT INTO app.task_type (id, workspace_id, list_id, name, position)
  SELECT pg_temp.id('type', n), pg_temp.id('workspace', 1), pg_temp.id('type list', 1), 'Type ' || n, n FROM generate_series(1, 4) n;
INSERT INTO app.label (id, workspace_id, name, position, color)
  SELECT pg_temp.id('label', n), pg_temp.id('workspace', 1), 'Label ' || n, n, 'blue' FROM generate_series(1, 20) n;
INSERT INTO app.field_definition (id, workspace_id, name, type)
  VALUES (pg_temp.id('field', 1), pg_temp.id('workspace', 1), 'Effort', 'number');
INSERT INTO app.field_definition (id, workspace_id, name, type)
  VALUES (pg_temp.id('field', 2), pg_temp.id('workspace', 1), 'Channels', 'multi_select'),
         (pg_temp.id('field', 3), pg_temp.id('workspace', 1), 'Stage', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position)
  SELECT pg_temp.id('option ' || f, n), pg_temp.id('workspace', 1), pg_temp.id('field', f), 'Option ' || n, 'red', n
    FROM generate_series(2, 3) f, generate_series(1, 10) n;
-- All in every place, the first one required in every tenth.
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required)
  SELECT pg_temp.id('workspace', 1), pg_temp.id('place', n), pg_temp.id('field', f), 'task', f, f = 1 AND n % 10 = 0
    FROM generate_series(1, 2000) n, generate_series(1, 3) f;

-- Three quarters are done, the urgent ones almost all of them. 2 percent are in the trash.
INSERT INTO app.task (id, workspace_id, title, description, status_id, type_id, priority, assignee_id,
                      deadline_date, created_by, created_at, updated_at, deleted_at)
  SELECT pg_temp.id('task', n), pg_temp.id('workspace', 1),
         'Task ' || n || ' ' || split_part(words, ' ', 1) || ' ' || split_part(words, ' ', 2), words,
         pg_temp.id('status', CASE WHEN pg_temp.pick('open', n) < CASE priority WHEN 5 THEN 0.02 ELSE 0.27 END
                                   THEN 1 + n % 3 ELSE 4 + n % 2 END),
         pg_temp.id('type', 1 + n % 4),
         (ARRAY['none', 'low', 'medium', 'high', 'urgent'])[priority]::app.task_priority,
         CASE WHEN n % 3 = 0 THEN pg_temp.id('account', 3 + n % 198) END,
         CASE WHEN n % 2 = 0 THEN DATE '2026-01-01' + (n % 700)::int END,
         pg_temp.id('account', 1), TIMESTAMPTZ '2024-01-01' + n * interval '5 minutes',
         TIMESTAMPTZ '2024-01-01' + n * interval '6 minutes',
         CASE WHEN pg_temp.pick('trash', n) < 0.02 THEN now() - interval '5 days' END
    FROM (SELECT n, 1 + floor(pg_temp.pick('priority', n) * 5)::int AS priority
            FROM generate_series(1, ${OBJECTS}) n) x JOIN pg_temp.text USING (n);
-- Place 1 holds 5000 tasks, the others share the rest evenly. 2 percent are in a second place.
INSERT INTO app.task_project (task_id, project_id, workspace_id)
  SELECT pg_temp.id('task', n), pg_temp.id('place', CASE WHEN n % 40 = 0 THEN 1 ELSE 1 + n % 2000 END),
         pg_temp.id('workspace', 1) FROM generate_series(1, ${OBJECTS}) n
  UNION
  SELECT pg_temp.id('task', n), pg_temp.id('place', 1 + (n * 13) % 2000), pg_temp.id('workspace', 1)
    FROM generate_series(1, ${OBJECTS}, 50) n;
INSERT INTO app.task_number (project_id, number, task_id, workspace_id, is_origin)
  SELECT project_id, row_number() OVER (PARTITION BY project_id ORDER BY task_id), task_id, workspace_id,
         row_number() OVER (PARTITION BY task_id ORDER BY project_id) = 1 FROM app.task_project;
INSERT INTO app.task_label (task_id, workspace_id, label_id)
  SELECT DISTINCT pg_temp.id('task', n), pg_temp.id('workspace', 1), pg_temp.id('label', 1 + (n * k) % 20)
    FROM generate_series(1, ${OBJECTS}) n, generate_series(1, 2) k;
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, number_value)
  SELECT pg_temp.id('workspace', 1), pg_temp.id('field', 1), 'number', pg_temp.id('task', n), n % 40
    FROM generate_series(1, ${OBJECTS}, 2) n;
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, option_ids)
  SELECT pg_temp.id('workspace', 1), pg_temp.id('field', 2), 'multi_select', pg_temp.id('task', n),
         ARRAY[pg_temp.id('option 2', 1 + n % 10), pg_temp.id('option 2', 1 + n % 7)]
    FROM generate_series(1, ${OBJECTS}, 4) n;
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, option_id)
  SELECT pg_temp.id('workspace', 1), pg_temp.id('field', 3), 'single_select', pg_temp.id('task', n),
         pg_temp.id('option 3', 1 + n % 9)
    FROM generate_series(1, ${OBJECTS}, 2) n;
INSERT INTO app.task_parent (task_id, parent_id, workspace_id)
  SELECT pg_temp.id('task', n), pg_temp.id('task', n - 1), pg_temp.id('workspace', 1)
    FROM generate_series(11, ${OBJECTS}, 10) n;
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id)
  SELECT pg_temp.id('task', n), pg_temp.id('task', n - 1 - n % 50), pg_temp.id('workspace', 1)
    FROM generate_series(100, ${OBJECTS}, 5) n;
INSERT INTO app.task_claim (task_id, workspace_id, created_by, expires_at)
  SELECT pg_temp.id('task', n), pg_temp.id('workspace', 1), pg_temp.id('account', 1), now() + interval '30 days'
    FROM generate_series(1, ${OBJECTS}, 1000) n;
-- The first task of place 1 has a long history, the others three entries.
INSERT INTO app.task_history (task_id, workspace_id, created_by, field, old_value, new_value)
  SELECT pg_temp.id('task', n), pg_temp.id('workspace', 1), pg_temp.id('account', 1),
         (ARRAY['title', 'projects', 'status'])[1 + k % 3], NULL::jsonb, to_jsonb(pg_temp.id('place', k))
    FROM generate_series(1, ${OBJECTS}) n, generate_series(1, 3) k
  UNION ALL
  SELECT pg_temp.id('task', 40), pg_temp.id('workspace', 1), pg_temp.id('account', 1),
         (ARRAY['title', 'projects', 'status'])[1 + k % 3], NULL::jsonb, to_jsonb(pg_temp.id('place', k))
    FROM generate_series(4, 1000) k;

-- Place 1 holds 5000 pages, one of them above all others. The others are trees of 100 with five
-- subpages each.
INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title, version, title_version, created_by)
  SELECT pg_temp.id('page', n), pg_temp.id('workspace', 1),
         pg_temp.id('place', CASE WHEN n % 40 = 0 THEN 1 ELSE 1 + n % 2000 END),
         CASE WHEN n % 40 = 0 AND n > 40 THEN pg_temp.id('page', 40)
              WHEN n % 40 <> 0 AND n > 2000 THEN pg_temp.id('page', n % 2000 + (n / 2000 - 1) / 5 * 2000) END,
         n, 'Page ' || n || ' ' || split_part(words, ' ', 3),
         2, 2, pg_temp.id('account', 1)
    FROM generate_series(1, ${OBJECTS}) n JOIN pg_temp.text USING (n);
INSERT INTO app.page_label (page_id, label_id, workspace_id)
  SELECT pg_temp.id('page', n), pg_temp.id('label', 1 + n % 4), pg_temp.id('workspace', 1)
    FROM generate_series(1, ${OBJECTS}) n;
INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, content, created_by, created_at)
  SELECT p.id, p.workspace_id, v, p.title, ARRAY(SELECT l.label_id FROM app.page_label l WHERE l.page_id = p.id), repeat('Synthetic text. ', 50), p.created_by,
         TIMESTAMPTZ '2024-01-01' + p.position::int * interval '7 minutes'
    FROM app.page p, generate_series(1, 2) v;
-- A paragraph, and under a heading another one and a table, about 160 words.
INSERT INTO app.page_content (page_id, workspace_id, revision, content)
  SELECT pg_temp.id('page', a.n), pg_temp.id('workspace', 1), 0, jsonb_build_object('formatVersion', 1, 'type', 'doc',
         'content', jsonb_build_array(
           pg_temp.block('paragraph', 'a', a.words),
           pg_temp.block('heading', 'b', 'Chapter ' || split_part(b.words, ' ', 1)),
           pg_temp.block('paragraph', 'c', b.words),
           jsonb_build_object('type', 'table', 'content', jsonb_build_array(jsonb_build_object('type', 'tableRow',
             'content', jsonb_build_array(pg_temp.block('tableCell', 'd', 'Cell'), pg_temp.block('tableCell', 'e', 'Value')))))))
    FROM pg_temp.text a JOIN pg_temp.text b ON b.n = 1 + (a.n * 7) % ${OBJECTS};
INSERT INTO app.page_head (page_id, workspace_id) SELECT id, workspace_id FROM app.page;

-- Two changes per object. One in a thousand concerns the workspace itself.
INSERT INTO app.change (workspace_id, seq, project_id, object_type, object_id, kind, version)
  SELECT pg_temp.id('workspace', 1), n,
         CASE WHEN n % 1000 = 0 THEN NULL
              WHEN n % 40 = 0 THEN pg_temp.id('place', 1) ELSE pg_temp.id('place', 1 + n % 2000) END,
         CASE WHEN n % 1000 = 0 THEN 'label' WHEN n % 2 = 0 THEN 'task' ELSE 'page' END,
         pg_temp.id(CASE WHEN n % 2 = 0 THEN 'task' ELSE 'page' END, 1 + n % ${OBJECTS}), 'upsert', 1
    FROM generate_series(1, 800000) n;
INSERT INTO app.change_head (workspace_id, last_seq) VALUES (pg_temp.id('workspace', 1), 800000);
SET session_replication_role = origin;
INSERT INTO app.search_synonym (workspace_id, terms, keys)
  VALUES (pg_temp.id('workspace', 1), ARRAY['fastrohöung', 'verbaen', 'baba rechbaung'], '{}');
${DROP_SEARCH_INDEXES}
SELECT app.request_search_rebuild();
COMMIT;
ANALYZE;
SET synchronous_commit = off;
`;
const INDEX_FILL = `
BEGIN;
${CREATE_SEARCH_INDEXES}
COMMIT;
VACUUM ANALYZE;
`;

// The words are made as in FILL, but in 200 passages of 2500 characters, of which every file takes 20:
// as many words as there are in 1 GB of text cannot be put together one by one. Every 200th file holds
// the same rare word, "seltendatei<n>".
const FILL_FILES = `
BEGIN;
SET session_replication_role = replica;
CREATE FUNCTION pg_temp.id(kind text, n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT overlay(overlay(md5(kind || n) placing '4' from 13) placing '8' from 17)::uuid $$;
CREATE TEMP TABLE word AS
  SELECT n, s[1 + n % 30] || s[1 + n / 30 % 30] || CASE WHEN n >= 900 THEN s[1 + n / 900 % 30] ELSE '' END
         || CASE WHEN n >= 27000 THEN 'x' ELSE '' END || (ARRAY['', 'ung', 'en', 'er', 'e', 'keit', 's'])[1 + n % 7] AS word
    FROM generate_series(0, 30000) n,
         string_to_array('ba rech ver auf ga lei stro mi ten kun de pla nor sche wi lu ange bot pro jek fa zie hö rü kla tra bel um satz gro', ' ') s;
CREATE TEMP TABLE passage AS
  SELECT p.n, left(string_agg(w.word, ' ' ORDER BY k), 2499) AS words
    FROM (SELECT n, k, floor(50 * power(601.0::float8,
                   (hashtextextended('file word' || n * 1000 + k, 0) & 1048575) / 1048576.0) - 50)::int AS number
            FROM generate_series(0, 199) n, generate_series(1, 500) k) p
    JOIN pg_temp.word w ON w.n = p.number
   GROUP BY p.n;

INSERT INTO app.auth_user (id, name, email, email_verified)
  SELECT pg_temp.id('account', n), 'Account ' || n, 'load-' || n || '@measure.test', true FROM generate_series(204, 205) n;
INSERT INTO app.workspace (id, name) VALUES (pg_temp.id('workspace', 2), 'Files');
INSERT INTO app.status_list (id, workspace_id, name) VALUES (pg_temp.id('status list', 2), pg_temp.id('workspace', 2), 'Standard');
INSERT INTO app.type_list (id, workspace_id, name) VALUES (pg_temp.id('type list', 2), pg_temp.id('workspace', 2), 'Standard');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT pg_temp.id('workspace', 2), pg_temp.id('account', n), r.id FROM generate_series(204, 205) n, app.role r
   WHERE r.workspace_id IS NULL AND r.key = 'member';
INSERT INTO app.project (id, workspace_id, name, code, status_list_id, status_list_owner_id, type_list_id, type_list_owner_id)
  SELECT pg_temp.id('file place', n), pg_temp.id('workspace', 2), 'Files ' || n, 'F' || to_char(n, 'FM0000'),
         pg_temp.id('status list', 2), pg_temp.id('workspace', 2), pg_temp.id('type list', 2), pg_temp.id('workspace', 2)
    FROM generate_series(1, 20) n;
INSERT INTO app.project_code (project_id, code, workspace_id)
  SELECT id, code, workspace_id FROM app.project WHERE workspace_id = pg_temp.id('workspace', 2);
INSERT INTO app.place (id, workspace_id, kind)
  SELECT id, workspace_id, 'project' FROM app.project WHERE workspace_id = pg_temp.id('workspace', 2);
-- Account 204 edits all of these places, account 205 sees them without their history.
INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id)
  SELECT pg_temp.id('file place', n), pg_temp.id('workspace', 2), pg_temp.id('account', a), r.id
    FROM generate_series(1, 20) n, generate_series(204, 205) a, app.role r
   WHERE r.workspace_id IS NULL AND r.key = CASE a WHEN 204 THEN 'project_editor' ELSE 'project_viewer' END;

INSERT INTO app.file (id, workspace_id, project_id, name, created_by)
  SELECT pg_temp.id('file', n), pg_temp.id('workspace', 2), pg_temp.id('file place', 1 + n % 20),
         'Datei ' || n || '.pdf', pg_temp.id('account', 204) FROM generate_series(1, 20000) n;
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key,
                              created_by, created_at, scan_state, scanned_at)
  SELECT f.id, f.workspace_id, 1, f.name, 'application/pdf', 100000, repeat('0', 64), 'load/' || f.id,
         f.created_by, TIMESTAMPTZ '2024-01-01' + (hashtextextended(f.name, 0) & 1023) * interval '1 day', 'clean', now()
    FROM app.file f WHERE f.workspace_id = pg_temp.id('workspace', 2);
-- A page per passage.
INSERT INTO app.file_text (file_id, number, state, content, section_starts, section_ids)
  SELECT pg_temp.id('file', f.n), 1, 'read',
         'seltendatei' || f.n % 200 || E'\\n' || string_agg(p.words, E'\\n' ORDER BY k),
         array_agg(CASE k WHEN 1 THEN 1 ELSE length('seltendatei' || f.n % 200) + 2 + (k - 1) * 2500 END ORDER BY k), array_agg('page:' || k ORDER BY k)
    FROM generate_series(1, 20000) f (n) CROSS JOIN generate_series(1, 20) k
    JOIN pg_temp.passage p ON p.n = (hashtextextended('passage', f.n * 100 + k) & 1048575) % 200
   GROUP BY f.n;
SET session_replication_role = origin;
${DROP_SEARCH_INDEXES}
-- In parts, so that not all texts are sorted on disk at once.
SELECT app.search_index('file', ARRAY(SELECT pg_temp.id('file', n) FROM generate_series(1, 20000) n WHERE n % 20 = k))
  FROM generate_series(0, 19) k;
${CREATE_SEARCH_INDEXES}
COMMIT;
VACUUM ANALYZE;
`;

// The texts are those of the tasks of FILL. Every 200th object holds the same rare word,
// "seltenweg<n>". Tasks and pages are deleted in groups of ten, one above the others.
const FILL_TRASH = `
BEGIN;
SET session_replication_role = replica;
CREATE FUNCTION pg_temp.id(kind text, n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT overlay(overlay(md5(kind || n) placing '4' from 13) placing '8' from 17)::uuid $$;
INSERT INTO app.auth_user (id, name, email, email_verified)
  SELECT pg_temp.id('account', n), 'Account ' || n, 'load-' || n || '@measure.test', true FROM generate_series(206, 207) n;
INSERT INTO app.workspace (id, name) VALUES (pg_temp.id('workspace', 3), 'Trash');
INSERT INTO app.status_list (id, workspace_id, name) VALUES (pg_temp.id('status list', 3), pg_temp.id('workspace', 3), 'Standard');
INSERT INTO app.type_list (id, workspace_id, name) VALUES (pg_temp.id('type list', 3), pg_temp.id('workspace', 3), 'Standard');
INSERT INTO app.workspace_setting (workspace_id) VALUES (pg_temp.id('workspace', 3));
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT pg_temp.id('workspace', 3), pg_temp.id('account', n), r.id FROM generate_series(206, 207) n, app.role r
   WHERE r.workspace_id IS NULL AND r.key = 'member';
INSERT INTO app.project (id, workspace_id, name, code, status_list_id, status_list_owner_id, type_list_id, type_list_owner_id)
  SELECT pg_temp.id('trash place', n), pg_temp.id('workspace', 3), 'Trash ' || n, 'T' || to_char(n, 'FM0000'),
         pg_temp.id('status list', 3), pg_temp.id('workspace', 3), pg_temp.id('type list', 3), pg_temp.id('workspace', 3)
    FROM generate_series(1, 200) n;
INSERT INTO app.project_code (project_id, code, workspace_id)
  SELECT id, code, workspace_id FROM app.project WHERE workspace_id = pg_temp.id('workspace', 3);
INSERT INTO app.place (id, workspace_id, kind)
  SELECT id, workspace_id, 'project' FROM app.project WHERE workspace_id = pg_temp.id('workspace', 3);
-- Account 206 edits all of these places, account 207 five of them.
INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id)
  SELECT pg_temp.id('trash place', n), pg_temp.id('workspace', 3), pg_temp.id('account', a), r.id
    FROM generate_series(1, 200) n, generate_series(206, 207) a, app.role r
   WHERE r.workspace_id IS NULL AND r.key = 'project_editor' AND (a = 206 OR n <= 5);
INSERT INTO app.task_status (id, workspace_id, list_id, name, position, color, category)
  VALUES (pg_temp.id('trash status', 1), pg_temp.id('workspace', 3), pg_temp.id('status list', 3), 'Open', 1, 'blue', 'open');
INSERT INTO app.label (id, workspace_id, name, position, color)
  VALUES (pg_temp.id('trash label', 1), pg_temp.id('workspace', 3), 'Note', 1, 'blue');

INSERT INTO app.task (id, workspace_id, title, description, status_id, created_by, created_at, updated_at,
                      deleted_at, deleted_by, deleted_with)
  SELECT pg_temp.id('trash task', n), pg_temp.id('workspace', 3), 'Task ' || n || ' seltenweg' || n % 200, t.description,
         pg_temp.id('trash status', 1), pg_temp.id('account', 206), now(), now(),
         now() - (n / 10) * interval '20 minutes', pg_temp.id('account', 206), pg_temp.id('trash task', n - n % 10)
    FROM generate_series(10, 15009) n JOIN app.task t ON t.id = pg_temp.id('task', n);
INSERT INTO app.task_parent (task_id, parent_id, workspace_id)
  SELECT pg_temp.id('trash task', n), pg_temp.id('trash task', n - n % 10), pg_temp.id('workspace', 3)
    FROM generate_series(10, 15009) n WHERE n % 10 <> 0;
-- 5 percent are in a second place.
INSERT INTO app.task_project (task_id, project_id, workspace_id)
  SELECT pg_temp.id('trash task', n), pg_temp.id('trash place', 1 + n / 10 % 200), pg_temp.id('workspace', 3)
    FROM generate_series(10, 15009) n
  UNION
  SELECT pg_temp.id('trash task', n), pg_temp.id('trash place', 1 + (n / 10 + 7) % 200), pg_temp.id('workspace', 3)
    FROM generate_series(10, 15009, 20) n;
INSERT INTO app.task_number (project_id, number, task_id, workspace_id, is_origin)
  SELECT project_id, row_number() OVER (PARTITION BY project_id ORDER BY task_id), task_id, workspace_id,
         row_number() OVER (PARTITION BY task_id ORDER BY project_id) = 1
    FROM app.task_project WHERE workspace_id = pg_temp.id('workspace', 3);
INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title, version, created_by,
                      deleted_at, deleted_by, deleted_with)
  SELECT pg_temp.id('trash page', n), pg_temp.id('workspace', 3), pg_temp.id('trash place', 1 + n / 10 % 200),
         CASE WHEN n % 10 <> 0 THEN pg_temp.id('trash page', n - n % 10) END, n, 'Page ' || n || ' seltenweg' || n % 200,
         1, pg_temp.id('account', 206),
         now() - (n / 10) * interval '50 minutes', pg_temp.id('account', 206), pg_temp.id('trash page', n - n % 10)
    FROM generate_series(10, 5009) n;
INSERT INTO app.page_label (page_id, label_id, workspace_id)
  SELECT p.id, pg_temp.id('trash label', 1), p.workspace_id
    FROM app.page p WHERE p.workspace_id = pg_temp.id('workspace', 3);
INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, content, created_by)
  SELECT p.id, p.workspace_id, 1, p.title, ARRAY[pg_temp.id('trash label', 1)], '', p.created_by
    FROM app.page p WHERE p.workspace_id = pg_temp.id('workspace', 3);
INSERT INTO app.page_content (page_id, workspace_id, revision, content)
  SELECT pg_temp.id('trash page', n), pg_temp.id('workspace', 3), 0, jsonb_build_object('formatVersion', 1, 'type', 'doc',
         'content', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content',
           jsonb_build_array(jsonb_build_object('type', 'text', 'text', t.description)))))
    FROM generate_series(10, 5009) n JOIN app.task t ON t.id = pg_temp.id('task', 20000 + n);
INSERT INTO app.page_head (page_id, workspace_id)
  SELECT id, workspace_id FROM app.page WHERE workspace_id = pg_temp.id('workspace', 3);
SET session_replication_role = origin;
SELECT app.search_index('project', ARRAY(SELECT pg_temp.id('trash place', n) FROM generate_series(1, 200) n));
SELECT app.search_index('task', ARRAY(SELECT pg_temp.id('trash task', n) FROM generate_series(10, 15009) n));
SELECT app.search_index('page', ARRAY(SELECT pg_temp.id('trash page', n) FROM generate_series(10, 5009) n));
COMMIT;
VACUUM ANALYZE;
`;

/** The same as pg_temp.id. */
const id = (kind: string, n: number) =>
  createHash("md5")
    .update(kind + n)
    .digest("hex")
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})/, "$1-$2-4$3-8$4-");

type Statement = { text: string; values: unknown[]; ms: number };
let statements: Statement[] = [];

/** What EXPLAIN accepts, unlike BEGIN and COMMIT. */
const HAS_PLAN = /^\s*(?:SELECT|WITH|VALUES|INSERT|UPDATE|DELETE|MERGE)\b/i;

/** Times every statement that the operations send, including the way to the database. */
function recordStatements(): void {
  const send = Client.prototype.query as (
    ...args: unknown[]
  ) => Promise<unknown>;
  Client.prototype.query = async function (
    this: Client,
    text: string,
    values: unknown[] = [],
  ) {
    const start = performance.now();
    const result = await send.call(this, text, values);
    statements.push({ text, values, ms: performance.now() - start });
    return result;
  } as unknown as typeof Client.prototype.query;
}

const find =
  (text: string, filter: SearchFilter = {}) =>
  async (actor: Actor) => {
    const { counts } = await search(actor, {
      text,
      filter,
      limit: 25,
      after: null,
      counts: true,
    });
    return Object.values(counts!)
      .filter(({ count }) => count > 0)
      .map(({ count, more }) => `${more ? "more than " : ""}${count}`)
      .join(" + ");
  };

/** The words are three in a row from the text of a file, undefined without files. */
function cases(
  id: (kind: string, n: number) => string,
  trash: boolean,
  bases: boolean,
  words?: string,
) {
  const workspace = id("workspace", 1);
  const actors: [string, Actor][] = [
    ["5 places", { accountId: id("account", 2) }],
    ["2000 places", { accountId: id("account", 1) }],
    [
      "2000 places, restricted token",
      { accountId: id("account", 1), tokenId: id("token", 1) },
    ],
    ["2000 places without history", { accountId: id("account", 203) }],
    ["5 places through a group", { accountId: id("account", 201) }],
    ["2000 places through 300 groups", { accountId: id("account", 202) }],
    [
      "2000 places through 300 groups, restricted token",
      { accountId: id("account", 202), tokenId: id("token", 2) },
    ],
  ];
  const page: TaskField[] = [
    "id",
    "title",
    "status",
    "statusCategory",
    "version",
    "blocked",
  ];
  const tasks =
    (place: number, sort: "createdAt" | "deadline", fields: ListField[]) =>
    async (actor: Actor) => {
      const page = await listTasksPage(actor, id("place", place), {
        filter: sort === "deadline" ? { statusCategory: ["open"] } : {},
        sort,
        descending: sort === "createdAt",
        limit: 50,
        after: null,
        fields,
      });
      return page.status === "ok" ? page.items.length : page.status;
    };
  const all =
    (
      filter: WorkspaceTaskFilter,
      {
        sort = "createdAt",
        descending = false,
        fields = page,
        after = null,
      }: {
        sort?: TaskOrder;
        descending?: boolean;
        fields?: TaskField[];
        after?: TaskCursor | null;
      } = {},
    ) =>
    async (actor: Actor) => {
      const result = await listWorkspaceTasksPage(actor, workspace, {
        filter,
        sort,
        descending,
        limit: 50,
        after,
        fields,
      });
      return result.status === "ok" ? result.items.length : result.status;
    };
  const groups =
    (groupBy: WorkspaceTaskGrouping, filter: WorkspaceTaskFilter = {}) =>
    async (actor: Actor) => {
      const result = await countWorkspaceTaskGroups(actor, workspace, {
        filter,
        groupBy,
      });
      if (result.status !== "ok") return result.status;
      const sum = result.groups.reduce((total, { count }) => total + count, 0);
      return `${sum} in ${result.groups.length}`;
    };
  const effort = id("field", 1);
  const channels = id("field", 2);
  // A handful of all tasks, and the planner cannot tell.
  const rare: WorkspaceTaskFilter = {
    customFields: { [effort]: [35] },
    label: [id("label", 16)],
    blocked: true,
    statusCategory: ["open"],
    priority: ["urgent"],
  };
  const next = (filter: Parameters<typeof getNextTask>[1]) => (actor: Actor) =>
    getNextTask(actor, filter).then(({ task }) => task?.title ?? "none");
  const changes = (after: number) => async (actor: Actor) => {
    const page = await listChanges(actor, workspace, { after, limit: 100 });
    return page.status === "ok" ? page.items.length : page.status;
  };
  const operations: [string, (actor: Actor) => Promise<unknown>][] = [
    ["task list, place with 100 tasks", tasks(500, "createdAt", page)],
    ["task list, place with 5000 tasks", tasks(1, "createdAt", page)],
    [
      "task list, 5000 tasks, open by deadline, all fields",
      tasks(1, "deadline", [...TASK_FIELDS]),
    ],
    ["workspace tasks, first page", all({}, { descending: true })],
    [
      "workspace tasks, page in the middle",
      all({}, { after: { key: null, id: id("task", 100_000) } }),
    ],
    [
      "workspace tasks, last page",
      all({}, { after: { key: null, id: id("task", 199_920) } }),
    ],
    [
      "workspace tasks, all fields",
      all({}, { descending: true, fields: [...TASK_FIELDS] }),
    ],
    [
      "workspace tasks, open by deadline",
      all({ statusCategory: ["open"] }, { sort: "deadline" }),
    ],
    [
      "workspace tasks, by deadline, those without one",
      all(
        {},
        { sort: "deadline", after: { key: null, id: id("task", 100_000) } },
      ),
    ],
    [
      "workspace tasks, by priority",
      all({}, { sort: "priority", descending: true }),
    ],
    [
      "workspace tasks, by last change",
      all({}, { sort: "updatedAt", descending: true }),
    ],
    ["workspace tasks, by position", all({}, { sort: "position" })],
    ["workspace tasks, by number", all({}, { sort: { fieldId: effort } })],
    [
      "workspace tasks, by several options",
      all({}, { sort: { fieldId: channels } }),
    ],
    [
      "workspace tasks, deep page by number",
      all(
        {},
        {
          sort: { fieldId: effort },
          after: { key: "37", id: id("task", 100_000) },
        },
      ),
    ],
    ["workspace tasks, own", all({ assignee: ["me"] })],
    [
      "workspace tasks, of one person",
      all({ assignee: [id("account", 6)] }, { sort: "deadline" }),
    ],
    ["workspace tasks, one project", all({ project: [id("place", 500)] })],
    ["workspace tasks, overdue", all({ deadline: "overdue" })],
    ["workspace tasks, blocked", all({ blocked: true })],
    ["workspace tasks, claimed", all({ claimed: true })],
    ["workspace tasks, incomplete", all({ incomplete: true })],
    ["workspace tasks, without a label", all({ label: [null] })],
    ["workspace tasks, without a parent", all({ parent: [null] })],
    [
      "workspace tasks, number or none",
      all({ customFields: { [effort]: [39, null] } }),
    ],
    ["workspace tasks, rare match", all(rare)],
    [
      "workspace tasks, rare match by number",
      all(rare, { sort: { fieldId: effort } }),
    ],
    ["workspace tasks, no match", all({ milestone: true })],
    ["workspace counts, by status", groups("status")],
    ["workspace counts, by project", groups("project")],
    ["workspace counts, by section", groups("section")],
    ["workspace counts, by deadline", groups("deadline")],
    ["workspace counts, by option", groups({ fieldId: id("field", 3) })],
    [
      "workspace counts, by assignee, with label and number",
      groups("assignee", {
        label: [null, id("label", 1)],
        customFields: { [effort]: [37, null] },
      }),
    ],
    ["workspace counts, rare match", groups("project", rare)],
    ["next task", next({})],
    ["next task, unassigned", next({ assignee: ["none"] })],
    ["next task, own, none there", next({ assignee: ["me"] })],
    ["next task, one place", next({ project: [id("place", 500)] })],
    ["changes, first page", changes(0)],
    ["changes, last page", changes(799_950)],
    [
      "pages, level of a page with 4999",
      async (actor) => {
        const result = await listPages(
          actor,
          { kind: "project", id: id("place", 1) },
          {
            parentId: id("page", 40),
            limit: 50,
            after: null,
            fields: [...PAGE_CORE_FIELDS],
          },
        );
        return result.status === "ok" ? result.items.length : result.status;
      },
    ],
    [
      "history, task with 1000 entries",
      async (actor) => {
        const page = await listHistory(actor, id("task", 40), {
          descending: true,
          limit: 50,
          after: null,
        });
        return page.status === "ok" ? page.items.length : page.status;
      },
    ],
    // Words of FILL: "derüumer" is rare, "baba" the most frequent one, "task" is in every title.
    ["search, rare word", find("derüumer")],
    ["search, frequent word", find("baba")],
    ["search, word in every object", find("task")],
    ["search, frequent and rare word", find("baba derüumer")],
    ["search, one of two frequent words", find("baba | rechbaung")],
    ["search, mistyped rare word", find("derüuemr")],
    ["search, mistyped frequent word", find("rechbuang")],
    ["search, part of rare words", find("contains:rüume")],
    ["search, part of most texts", find("contains:ung")],
    ["search, synonyms of a rare word", find("fastrohöung")],
    ["search, exact sequence", find('"baba rechbaung"')],
    ["search, exact sequence of three", find('"baba rechbaung verbaen"')],
    // At the end of every page.
    ["search, exact sequence in every page", find('"cell value"')],
    ["search, without an exact sequence", find('!"baba rechbaung verbaen"')],
    [
      "search, one of two exact sequences",
      find('"baba rechbaung" | "rechbaung baba"'),
    ],
    ["search, exclusions only", find("!baba !rechbaung")],
    ["search, frequent word in titles", find("baba", { titleOnly: true })],
    [
      "search, frequent word, one place",
      find("baba", { place: [id("place", 1)] }),
    ],
    ["search, without a text", find("")],
    [
      "search, without a text, person and time",
      find("", { person: [id("account", 1)], from: "2025-01-01" }),
    ],
    // "chapter" is in every page only, page 499 is above 99 others and page 40 above 4999.
    ["search, word in every page", find("chapter")],
    ["search, pages only", find("baba", { kind: ["page"] })],
    [
      "search, frequent word, one page label",
      find("baba", { kind: ["page"], label: [id("label", 1)] }),
    ],
    [
      "search, without a text, one page label",
      find("", { kind: ["page"], label: [id("label", 1)] }),
    ],
    [
      "search, frequent word, page with 99 subpages",
      find("baba", { page: [id("page", 499)] }),
    ],
    [
      "search, frequent word, page with 4999 subpages",
      find("baba", { page: [id("page", 40)] }),
    ],
    [
      "search, without a text, page with 4999 subpages",
      find("", { page: [id("page", 40)] }),
    ],
  ];
  const fileActors: [string, Actor][] = [
    ["files, 20 places", { accountId: id("account", 204) }],
    ["files, 20 places without history", { accountId: id("account", 205) }],
  ];
  // "seltendatei7" is in 100 files, "baba" in all of them, "datei" in every name.
  const fileOperations: [string, (actor: Actor) => Promise<unknown>][] = [
    ["files, rare word", find("seltendatei7")],
    ["files, frequent word", find("baba")],
    ["files, word in every name", find("datei")],
    ["files, frequent and rare word", find("baba seltendatei7")],
    ["files, two frequent words", find("baba rechbaung")],
    ["files, mistyped frequent word", find("rechbuang")],
    ["files, part of rare words", find("contains:rüume")],
    ["files, part of most texts", find("contains:ung")],
    ["files, exact sequence", find('"baba rechbaung"')],
    // A passage is in about every tenth file, the content type at the end of all.
    ["files, exact sequence of three", find(`"${words}"`)],
    ["files, exact sequence in every file", find('"application pdf"')],
    ["files, without an exact sequence", find(`!"${words}"`)],
    ["files, exclusions only", find("!baba !rechbaung")],
    ["files, frequent word in titles", find("baba", { titleOnly: true })],
    ["files, without a text", find("")],
  ];
  // Account 1 finds the deleted tasks of FILL, about 4000, the others those of FILL_TRASH.
  const trashActors: [string, Actor][] = [
    ["trash, 2000 places", { accountId: id("account", 1) }],
    ...(trash
      ? ([
          ["trash, 200 places", { accountId: id("account", 206) }],
          ["trash, 5 places", { accountId: id("account", 207) }],
        ] as [string, Actor][])
      : []),
  ];
  const deleted = { deleted: true };
  const trashOperations: [string, (actor: Actor) => Promise<unknown>][] = [
    ["trash, rare word", find("seltenweg7", deleted)],
    ["trash, frequent word", find("baba", deleted)],
    ["trash, word in every task", find("task", deleted)],
    ["trash, mistyped frequent word", find("rechbuang", deleted)],
    ["trash, word that is nowhere", find("xylophonist", deleted)],
    ["trash, part of most texts", find("contains:ung", deleted)],
    ["trash, exact sequence", find('"baba rechbaung"', deleted)],
    ["trash, exclusions only", find("!baba !rechbaung", deleted)],
    ["trash, synonyms of a rare word", find("fastrohöung", deleted)],
    [
      "trash, frequent word in titles",
      find("baba", { ...deleted, titleOnly: true }),
    ],
    ["trash, without a text", find("", deleted)],
    ["trash, pages only", find("", { ...deleted, kind: ["page"] })],
  ];
  const projects = (sort: ProjectOrder) => async (actor: Actor) => {
    const result = await listProjectsPage(actor, workspace, {
      sort,
      limit: 50,
      after: null,
    });
    return result.status === "ok" ? result.items.length : result.status;
  };
  // As the page of the overview reads them.
  const grouped =
    (sort: ProjectOrder, groupBy: ProjectGrouping | null) =>
    async (actor: Actor) => {
      const result = await listProjectGroups(actor, workspace, {
        sort,
        groupBy,
        perGroup: 50,
        rows: 500,
      });
      return result.status === "ok"
        ? result.groups.reduce((sum, { items }) => sum + items.length, 0)
        : result.status;
    };
  const projectActors: [string, Actor][] = [
    ["2000 places", { accountId: id("account", 1) }],
  ];
  const projectOperations: [string, (actor: Actor) => Promise<unknown>][] = [
    ["project overview, by name", projects("name")],
    ["project overview, by progress", projects("progress")],
    ...([null, "status", "lead"] as const).flatMap((groupBy) =>
      (["name", "progress"] as const).map(
        (sort): [string, (actor: Actor) => Promise<unknown>] => [
          `project page, ${groupBy ? `grouped by ${groupBy}` : "no groups"}, by ${sort}`,
          grouped(sort, groupBy),
        ],
      ),
    ),
    [
      "project choices",
      async (actor) =>
        (await getProjectChoices(actor, workspace))?.fields.length,
    ],
    [
      "workspace projects",
      async (actor) =>
        (await getWorkspaceProjects(actor, workspace))?.projects.length,
    ],
    [
      "project counts, by status",
      async (actor) => {
        const result = await countProjectGroups(actor, workspace, {
          filter: {},
          groupBy: "status",
        });
        return result.status === "ok" ? result.groups.length : result.status;
      },
    ],
  ];
  const combine = (
    list: typeof operations,
    who: typeof actors,
  ): {
    name: string;
    who: string;
    actor: Actor;
    run: (actor: Actor) => Promise<unknown>;
  }[] =>
    list.flatMap(([name, run]) =>
      who.map(([label, actor]) => ({ name, who: label, actor, run })),
    );
  return [
    ...combine(operations, actors),
    ...combine(projectOperations, projectActors),
    ...(words ? combine(fileOperations, fileActors) : []),
    ...combine(trashOperations, trashActors),
    ...(bases
      ? combine(
          baseCases(id, find),
          actors.filter(([, { accountId }]) =>
            [1, 2, 203].some((n) => accountId === id("account", n)),
          ),
        )
      : []),
  ];
}

async function measure(
  explain: boolean,
  trash: boolean,
  bases: boolean,
  words?: string,
): Promise<void> {
  const only = process.argv[3] ?? "";
  recordStatements();
  console.log("| Query | Account | Result | Median ms | Maximum ms |");
  console.log("| --- | --- | --- | ---: | ---: |");
  for (const { name, who, actor, run } of cases(id, trash, bases, words)) {
    if (!`${name} ${who}`.includes(only)) continue;
    const times: number[] = [];
    let result: unknown;
    let slowest: Statement | undefined;
    // The first run only fills the caches. What takes seconds is not repeated as often.
    for (let i = 0; i <= RUNS && (times.length < 5 || times[0]! < 1000); i++) {
      statements = [];
      result = await run(actor);
      if (i > 0) times.push(statements.reduce((sum, { ms }) => sum + ms, 0));
      slowest = statements
        .filter(({ text }) => HAS_PLAN.test(text))
        .sort((a, b) => b.ms - a.ms)[0];
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    console.log(
      `| ${name} | ${who} | ${String(result)} | ${median.toFixed(1)} | ${times.at(-1)!.toFixed(1)} |`,
    );
    if (explain && slowest) {
      const plan = await withActingAccount(actor, (client) =>
        client.query<{ "QUERY PLAN": string }>(
          `EXPLAIN (ANALYZE, BUFFERS) ${slowest.text}`,
          slowest.values,
        ),
      );
      console.log(plan.rows.map((row) => row["QUERY PLAN"]).join("\n"));
    }
  }
}

function connectApp(url: string): void {
  const app = new URL(url);
  Object.assign(process.env, {
    DB_HOST: app.hostname,
    DB_PORT: app.port || "5432",
    DB_NAME: app.pathname.slice(1),
    DB_USER: app.username,
    DB_PASSWORD: decodeURIComponent(app.password),
  });
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  const { MEASURE_ADMIN_URL, MEASURE_APP_URL } = process.env;
  if (
    !MEASURE_ADMIN_URL ||
    !MEASURE_APP_URL ||
    ![
      "fill",
      "fill-files",
      "fill-trash",
      "fill-bases",
      "measure",
      "explain",
      "change-bases",
    ].includes(mode ?? "")
  ) {
    throw new Error(
      "Expected fill, fill-files, fill-trash, fill-bases, measure, explain or change-bases, and MEASURE_ADMIN_URL and MEASURE_APP_URL of a throwaway database",
    );
  }
  const admin = new Client({ connectionString: MEASURE_ADMIN_URL });
  await admin.connect();
  let trash = false;
  let bases = false;
  let words: string | undefined;
  // One by one, because VACUUM refuses to run together with others.
  const run = async (script: string) => {
    for (const statement of script.split(/;\n/)) {
      if (statement.trim()) await admin.query(statement);
    }
  };
  try {
    const { rows } = await admin.query<{
      empty: boolean;
      filled: boolean;
      files: boolean;
      trash: boolean;
      bases: boolean;
    }>(
      `SELECT NOT EXISTS (SELECT 1 FROM app.auth_user) AS empty,
              EXISTS (SELECT 1 FROM app.workspace WHERE name = $1) AS filled,
              EXISTS (SELECT 1 FROM app.file) AS files,
              EXISTS (SELECT 1 FROM app.workspace WHERE name = 'Trash') AS trash,
              EXISTS (SELECT 1 FROM app.base) AS bases`,
      [MARKER],
    );
    if (mode === "fill") {
      if (!rows[0]!.empty) throw new Error("The database holds accounts");
      await run(FILL);
      // Step by step as the worker does it. In one block of SQL the server would not learn of the
      // growing tables and keep to the plans for empty ones.
      let left = true;
      while (left) {
        await admin.query("SELECT app.rebuild_search_step()");
        const { rows } = await admin.query<{ left: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM app.search_rebuild) AS left",
        );
        left = rows[0]!.left;
      }
      await run(INDEX_FILL);
      return;
    }
    if (!rows[0]!.filled) throw new Error("The database is not filled");
    trash = rows[0]!.trash;
    bases = rows[0]!.bases;
    if (mode === "fill-files") {
      if (rows[0]!.files) throw new Error("The database holds files");
      await run(FILL_FILES);
      return;
    }
    if (mode === "fill-trash") {
      if (trash) throw new Error("The database holds the trash");
      await run(FILL_TRASH);
      return;
    }
    if (mode === "fill-bases") {
      if (bases) throw new Error("The database holds bases");
      await fillBases(admin, run, OBJECTS);
      return;
    }
    if (mode === "change-bases") {
      if (!bases) throw new Error("The database holds no bases");
      connectApp(MEASURE_APP_URL);
      await changeBases(admin, id, find);
      await closePool();
      return;
    }
    const { rows: files } = await admin.query<{ words: string }>(
      `SELECT array_to_string((string_to_array(split_part(plain, ' | ', 2), ' '))[2:4], ' ') AS words
         FROM app.search_plain WHERE kind = 'file' ORDER BY object_id LIMIT 1`,
    );
    words = files[0]?.words;
  } finally {
    await admin.end();
  }
  connectApp(MEASURE_APP_URL);
  await measure(mode === "explain", trash, bases, words);
  await closePool();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
