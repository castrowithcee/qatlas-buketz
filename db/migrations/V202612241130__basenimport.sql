-- Import of tables with their fields, options, entries and links into a base: the import itself with
-- what was uploaded, and where the imported objects come from. Beside the import of tasks and that of
-- pages, on the same principles.
--
-- An import belongs to whoever uploaded it, the account in person or one of its tokens, and nobody
-- else sees it. It is only reached with project.edit in its base. What has not been executed until
-- expires_at, the worker deletes with everything uploaded.

CREATE TABLE app.base_import (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  base_id          uuid        NOT NULL,
  -- Cascade instead of SET NULL: without its token the import would pass to the account in person.
  created_by       uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  -- NULL until a file that names its source itself is read.
  source           text        CHECK (source <> ''),
  format           text        NOT NULL CHECK (format IN ('buketz-base', 'csv')),
  -- uploading: takes the content. analyzed: the columns of a CSV file are known. read: what was
  -- uploaded is known as app.base_import_item. reading, previewing and executing: the worker is at
  -- it. failed: it gave up, error_code says why.
  status           text        NOT NULL DEFAULT 'uploading' CHECK (status IN (
    'uploading', 'reading', 'analyzed', 'read', 'previewing', 'previewed', 'executing', 'executed',
    'failed')),
  error_code       text,
  -- Where the file is wrong, only with an error_code: { path, message }.
  error            jsonb,

  -- What a CSV file looks like, how it is to be read, and the rows that were left out.
  csv              jsonb,
  -- Everything of the source but its entries (src/lib/import/bases/format.ts). It and the two numbers
  -- are known once it is read.
  structure        jsonb,
  entry_count      integer,
  link_count       integer,

  -- What was decided about tables, fields, options and persons. Everything else goes by its origin and
  -- its name (src/lib/import/bases/mapping.ts).
  mapping          jsonb       NOT NULL DEFAULT '[]',
  -- Totals of the preview, only while the preview is complete and counts.
  summary          jsonb,
  -- What the preview made of every table, field, option and person, NULL without one. The execution
  -- goes by it instead of deciding again, and notes here what it has added to the base
  -- (src/lib/import/bases/structure.ts).
  objects          jsonb,
  -- When the preview was requested. What other imports have added since then it may not know.
  previewed_at     timestamptz,
  -- What the source and the base hold, NULL until the import is executed.
  reconciliation   jsonb,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz DEFAULT now() + interval '7 days',
  UNIQUE (id, workspace_id),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE,
  CHECK (error_code IS NULL OR status = 'failed'),
  CHECK (error IS NULL OR error_code IS NOT NULL),
  CHECK (source IS NOT NULL OR (structure IS NULL AND format <> 'csv')),
  CHECK (expires_at IS NOT NULL OR status IN ('executing', 'executed'))
);
CREATE INDEX base_import_list_idx ON app.base_import (base_id, created_by, created_at DESC, id DESC);
CREATE INDEX base_import_created_by_idx ON app.base_import (created_by);
CREATE INDEX base_import_created_by_token_idx ON app.base_import (created_by_token);
CREATE INDEX base_import_expires_at_idx ON app.base_import (expires_at);
CREATE TRIGGER base_import_version BEFORE UPDATE ON app.base_import
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- What was uploaded, in the storage until its entries are here instead. A CSV file stays, because it
-- can be read again with other settings. db/files.sh puts these contents into the backup, so
-- storage_key, size and sha256 keep their names.
CREATE TABLE app.base_import_content (
  storage_key  text   NOT NULL PRIMARY KEY,
  import_id    uuid   NOT NULL UNIQUE,
  workspace_id uuid   NOT NULL,
  size         bigint NOT NULL CHECK (size >= 0),
  sha256       text   NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY (import_id, workspace_id) REFERENCES app.base_import (id, workspace_id) ON DELETE CASCADE
);

-- One row per entry, so that every step goes through a large base in parts.
CREATE TABLE app.base_import_item (
  import_id    uuid    NOT NULL,
  workspace_id uuid    NOT NULL,
  -- From 1, in the order of the tables and of the entries in them.
  number       integer NOT NULL,
  -- Ids in the source. That of an entry counts within its table.
  origin_table text    NOT NULL,
  origin_id    text    NOT NULL,
  -- What the first field says, to tell the entries apart.
  title        text    NOT NULL,
  data         jsonb   NOT NULL,

  -- The preview, NULL until it is made. It only counts while the import is previewed.
  outcome      text CHECK (outcome IN ('new', 'same', 'different', 'invalid', 'skipped')),
  result       jsonb,
  -- Version of the entry in the preview. Whatever has another one was changed by somebody else.
  entry_version integer,

  -- What the execution has to do next. It changes in the transaction that does it, so an execution
  -- goes on wherever it was interrupted. Links come after all entries, because they need both ends.
  step         text    NOT NULL DEFAULT 'entry' CHECK (step IN ('entry', 'links', 'done')),
  -- What became of it, NULL until its first step.
  executed     text CHECK (executed IN ('created', 'unchanged', 'overwritten', 'rejected', 'skipped')),
  problems     jsonb   NOT NULL DEFAULT '[]',
  -- Whether a manager of the base chose it to be overwritten.
  overwrite    boolean NOT NULL DEFAULT false,
  -- How the entry in the base compares with the source once the execution is over.
  comparison   jsonb,
  PRIMARY KEY (import_id, number),
  UNIQUE (import_id, origin_table, origin_id),
  FOREIGN KEY (import_id, workspace_id) REFERENCES app.base_import (id, workspace_id) ON DELETE CASCADE,
  CHECK ((step = 'entry') = (executed IS NULL))
);

-- The links between the entries of the source, one row for both ends like app.base_entry_link. A link
-- counts that either end names.
CREATE TABLE app.base_import_link (
  import_id       uuid    NOT NULL,
  workspace_id    uuid    NOT NULL,
  -- Number of the field in the source that comes first of the two sides, over all tables.
  field           integer NOT NULL,
  from_id         text    NOT NULL,
  to_id           text    NOT NULL,
  -- The place in the list of each end, NULL when that end does not name the link.
  position        integer,
  target_position integer,
  PRIMARY KEY (import_id, field, from_id, to_id),
  FOREIGN KEY (import_id, workspace_id) REFERENCES app.base_import (id, workspace_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(position, target_position) > 0)
);
CREATE INDEX base_import_link_to_idx ON app.base_import_link (import_id, field, to_id);

-- What the last import of a source into a base decided whose execution began, for the next one to
-- start with. Without it, a repeated import would make again what was left out.
CREATE TABLE app.base_import_source (
  workspace_id uuid  NOT NULL,
  base_id      uuid  NOT NULL,
  source       text  NOT NULL CHECK (source <> ''),
  mapping      jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (base_id, source),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE
);

-- Where an imported table, field, option or entry comes from. It counts within one base: the same
-- source imported into another one makes objects of its own there. The row goes with its object. An id
-- of the source counts within the table and, for an option, the field that it belongs to.
CREATE TABLE app.base_import_origin (
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  source       text        NOT NULL CHECK (source <> ''),
  kind         text        NOT NULL CHECK (kind IN ('table', 'field', 'option', 'entry')),
  origin_table text        NOT NULL DEFAULT '',
  origin_field text        NOT NULL DEFAULT '',
  origin_id    text        NOT NULL CHECK (origin_id <> ''),
  table_id     uuid        REFERENCES app.base_table (id) ON DELETE CASCADE,
  field_id     uuid        REFERENCES app.base_field (id) ON DELETE CASCADE,
  option_id    uuid        REFERENCES app.base_field_option (id) ON DELETE CASCADE,
  entry_id     uuid        REFERENCES app.base_entry (id) ON DELETE CASCADE,
  imported_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (base_id, source, kind, origin_table, origin_field, origin_id),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(table_id, field_id, option_id, entry_id) = 1
    AND (kind = 'table') = (table_id IS NOT NULL) AND (kind = 'field') = (field_id IS NOT NULL)
    AND (kind = 'option') = (option_id IS NOT NULL) AND (kind = 'entry') = (entry_id IS NOT NULL)),
  CHECK ((kind = 'table') = (origin_table = '') AND (kind = 'option') = (origin_field <> ''))
);
CREATE INDEX base_import_origin_table_id_idx ON app.base_import_origin (table_id) WHERE table_id IS NOT NULL;
CREATE INDEX base_import_origin_field_id_idx ON app.base_import_origin (field_id) WHERE field_id IS NOT NULL;
CREATE INDEX base_import_origin_option_id_idx ON app.base_import_origin (option_id) WHERE option_id IS NOT NULL;
CREATE INDEX base_import_origin_entry_id_idx ON app.base_import_origin (entry_id) WHERE entry_id IS NOT NULL;

-- ----------------------------------------------------------------------------- uploads into a base

-- For now only the content of an import, no file.
ALTER TABLE app.file_upload
  ADD COLUMN base_id uuid,
  DROP CONSTRAINT file_upload_place_check,
  ADD CONSTRAINT file_upload_place_check CHECK (num_nonnulls(project_id, teamspace_id, personal_id, base_id) = 1),
  ADD FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_upload_base_id_idx ON app.file_upload (base_id) WHERE base_id IS NOT NULL;
ALTER POLICY file_upload_insert ON app.file_upload
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id, base_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (file_id IS NULL OR EXISTS (
      SELECT 1 FROM app.file f
       WHERE f.id = file_upload.file_id
         AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id, f.personal_id), 'project.edit')))
  );

-- As before, and the contents of an import into a base on top. No version of a file ever takes those.
CREATE OR REPLACE FUNCTION app.queue_file_removal() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME IN ('file_version', 'base_import_content') OR (TG_TABLE_NAME = 'page_import_content'
    AND NOT EXISTS (SELECT 1 FROM app.file_version WHERE storage_key = OLD.storage_key)) THEN
    INSERT INTO app.file_removal (storage_key, due_at) VALUES (OLD.storage_key, now())
      ON CONFLICT DO NOTHING;
  ELSIF TG_TABLE_NAME = 'page_import_content' THEN
    NULL;
  -- A released upload is deleted too, after its version or content was added.
  ELSIF NOT EXISTS (SELECT 1 FROM app.file_version WHERE storage_key = OLD.storage_key)
    AND NOT EXISTS (SELECT 1 FROM app.page_import_content WHERE storage_key = OLD.storage_key)
    AND NOT EXISTS (SELECT 1 FROM app.base_import_content WHERE storage_key = OLD.storage_key) THEN
    INSERT INTO app.file_removal (storage_key, due_at)
      VALUES (OLD.storage_key, app.file_upload_until(OLD.created_at))
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_import_content_removal AFTER DELETE ON app.base_import_content
  FOR EACH ROW EXECUTE FUNCTION app.queue_file_removal();

-- --------------------------------------------------------------------------------------- policies

ALTER TABLE app.base_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_import_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_import_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_import_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_import_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_import_origin ENABLE ROW LEVEL SECURITY;

CREATE POLICY base_import_select ON app.base_import FOR SELECT
  USING (created_by = (SELECT app.acting_account())
         AND created_by_token IS NOT DISTINCT FROM (SELECT app.acting_token())
         AND base_id IN (SELECT app.places_with_permission('project.edit')));
CREATE POLICY base_import_insert ON app.base_import FOR INSERT
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.has_place_permission(base_id, 'project.edit'));
CREATE POLICY base_import_update ON app.base_import FOR UPDATE
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token()
         AND app.has_place_permission(base_id, 'project.edit'))
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.has_place_permission(base_id, 'project.edit'));
CREATE POLICY base_import_delete ON app.base_import FOR DELETE
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token()
         AND app.has_place_permission(base_id, 'project.edit'));
-- The worker acts for no account when it cleans up. All it reaches are imports whose time is over,
-- and those of deleted accounts, whose rows stay.
CREATE POLICY base_import_over_select ON app.base_import FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL
         AND (expires_at <= now()
           OR created_by IN (SELECT u.id FROM app.auth_user u WHERE u.deleted_at IS NOT NULL)));
CREATE POLICY base_import_over_delete ON app.base_import FOR DELETE
  USING (app.acting_account() IS NULL
         AND (expires_at <= now()
           OR created_by IN (SELECT u.id FROM app.auth_user u WHERE u.deleted_at IS NOT NULL)));

-- The subselects are subject to the policies of app.base_import.
CREATE POLICY base_import_content_select ON app.base_import_content FOR SELECT
  USING (import_id IN (SELECT i.id FROM app.base_import i));
-- Only from a pending upload of whoever acts, so nobody can refer to the content of others.
CREATE POLICY base_import_content_insert ON app.base_import_content FOR INSERT
  WITH CHECK (import_id IN (SELECT i.id FROM app.base_import i)
              AND EXISTS (SELECT 1 FROM app.file_upload u
                           WHERE u.storage_key = base_import_content.storage_key));
CREATE POLICY base_import_content_delete ON app.base_import_content FOR DELETE
  USING (import_id IN (SELECT i.id FROM app.base_import i));

-- Items and links are deleted when a CSV file is read again with other settings.
CREATE POLICY base_import_item_select ON app.base_import_item FOR SELECT
  USING (import_id IN (SELECT i.id FROM app.base_import i));
CREATE POLICY base_import_item_insert ON app.base_import_item FOR INSERT
  WITH CHECK (import_id IN (SELECT i.id FROM app.base_import i));
CREATE POLICY base_import_item_update ON app.base_import_item FOR UPDATE
  USING (import_id IN (SELECT i.id FROM app.base_import i))
  WITH CHECK (import_id IN (SELECT i.id FROM app.base_import i));
CREATE POLICY base_import_item_delete ON app.base_import_item FOR DELETE
  USING (import_id IN (SELECT i.id FROM app.base_import i));

CREATE POLICY base_import_link_select ON app.base_import_link FOR SELECT
  USING (import_id IN (SELECT i.id FROM app.base_import i));
CREATE POLICY base_import_link_insert ON app.base_import_link FOR INSERT
  WITH CHECK (import_id IN (SELECT i.id FROM app.base_import i));
CREATE POLICY base_import_link_update ON app.base_import_link FOR UPDATE
  USING (import_id IN (SELECT i.id FROM app.base_import i))
  WITH CHECK (import_id IN (SELECT i.id FROM app.base_import i));

CREATE POLICY base_import_link_delete ON app.base_import_link FOR DELETE
  USING (import_id IN (SELECT i.id FROM app.base_import i));

-- No delete policy from here on: the rows go with the base, or with what they name.
CREATE POLICY base_import_source_select ON app.base_import_source FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.edit')));
CREATE POLICY base_import_source_insert ON app.base_import_source FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.edit'));
CREATE POLICY base_import_source_update ON app.base_import_source FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.edit'))
  WITH CHECK (app.has_place_permission(base_id, 'project.edit'));

-- Only for those who import, because it names the source.
CREATE POLICY base_import_origin_select ON app.base_import_origin FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.edit')));
-- The subselects keep an object of another base out.
CREATE POLICY base_import_origin_insert ON app.base_import_origin FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.edit') AND CASE kind
    WHEN 'table' THEN EXISTS (SELECT 1 FROM app.base_table t
                               WHERE t.id = table_id AND t.base_id = base_import_origin.base_id)
    WHEN 'field' THEN EXISTS (SELECT 1 FROM app.base_field f
                               WHERE f.id = field_id AND f.base_id = base_import_origin.base_id)
    WHEN 'option' THEN EXISTS (SELECT 1 FROM app.base_field_option o
                                WHERE o.id = option_id AND o.base_id = base_import_origin.base_id)
    ELSE EXISTS (SELECT 1 FROM app.base_entry e
                  WHERE e.id = entry_id AND e.base_id = base_import_origin.base_id) END);
CREATE POLICY base_import_origin_update ON app.base_import_origin FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.edit'))
  WITH CHECK (app.has_place_permission(base_id, 'project.edit') AND CASE kind
    WHEN 'table' THEN EXISTS (SELECT 1 FROM app.base_table t
                               WHERE t.id = table_id AND t.base_id = base_import_origin.base_id)
    WHEN 'field' THEN EXISTS (SELECT 1 FROM app.base_field f
                               WHERE f.id = field_id AND f.base_id = base_import_origin.base_id)
    WHEN 'option' THEN EXISTS (SELECT 1 FROM app.base_field_option o
                                WHERE o.id = option_id AND o.base_id = base_import_origin.base_id)
    ELSE EXISTS (SELECT 1 FROM app.base_entry e
                  WHERE e.id = entry_id AND e.base_id = base_import_origin.base_id) END);
