-- Import of a collection of Markdown files as pages: the import itself with what was uploaded, and
-- where the imported pages and files come from. Beside the import of tasks, on the same principles.
--
-- An import belongs to whoever uploaded it, the account in person or one of its tokens, and nobody
-- else sees it. It is only reached with project.edit in its place, a project or a teamspace. What
-- has not been executed until expires_at, the worker deletes with everything uploaded.

CREATE TABLE app.page_import (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  place_id         uuid        NOT NULL,
  -- Cascade instead of SET NULL: without its token the import would pass to the account in person.
  created_by       uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE CASCADE,
  source           text        NOT NULL CHECK (source <> ''),
  -- uploading: takes contents. read: what was uploaded is known as app.page_import_item. reading,
  -- previewing and executing: the worker is at it. failed: it gave up, error_code says why.
  status           text        NOT NULL DEFAULT 'uploading' CHECK (status IN (
    'uploading', 'reading', 'read', 'previewing', 'previewed', 'executing', 'executed', 'failed')),
  error_code       text,

  -- The page under which the import goes, NULL for the top. Whoever uses it checks that it still
  -- lies in the place.
  parent_id        uuid,
  -- What was decided about the types that the source names (src/lib/import/mapping.ts). One without a
  -- decision goes to the page type of the same name.
  type_mapping     jsonb       NOT NULL DEFAULT '[]',
  -- For pages without a type of their own, NULL for the first active one.
  default_type_id  uuid,
  -- Whether the Markdown files also become files as they are.
  keep_originals   boolean     NOT NULL DEFAULT false,

  -- Known once it is read. strips_root: whether a folder around everything was left out.
  strips_root      boolean,
  page_count       integer,
  file_count       integer,
  -- What was left out: the number by kind, and paths that came more than once.
  skipped          jsonb,

  -- Totals of the preview, only while the preview is complete and counts.
  summary          jsonb,
  -- What the source and Buketz hold once the import is executed, only while it is.
  reconciliation   jsonb,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz DEFAULT now() + interval '7 days',
  UNIQUE (id, workspace_id),
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id, workspace_id) REFERENCES app.page (id, workspace_id)
    ON DELETE SET NULL (parent_id),
  FOREIGN KEY (default_type_id, workspace_id) REFERENCES app.page_type (id, workspace_id),
  CHECK (error_code IS NULL OR status = 'failed'),
  CHECK (expires_at IS NOT NULL OR status IN ('executing', 'executed'))
);
CREATE INDEX page_import_list_idx ON app.page_import (place_id, created_by, created_at DESC, id DESC);
CREATE INDEX page_import_created_by_idx ON app.page_import (created_by);
CREATE INDEX page_import_created_by_token_idx ON app.page_import (created_by_token);
CREATE INDEX page_import_expires_at_idx ON app.page_import (expires_at);
CREATE INDEX page_import_parent_id_idx ON app.page_import (parent_id) WHERE parent_id IS NOT NULL;

CREATE TRIGGER page_import_version BEFORE UPDATE ON app.page_import
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- What was uploaded, in the storage until the import is over: an archive, which has no path and goes
-- once its entries are here instead, or files with their paths. The execution hands a content over to
-- the version of the file that it becomes, and its row here goes. db/files.sh puts these contents
-- into the backup, so storage_key, size and sha256 keep their names.
CREATE TABLE app.page_import_content (
  storage_key  text   NOT NULL PRIMARY KEY,
  import_id    uuid   NOT NULL,
  workspace_id uuid   NOT NULL,
  -- Text from the source, never a path of a file system.
  path         text,
  size         bigint NOT NULL CHECK (size >= 0),
  sha256       text   NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE NULLS NOT DISTINCT (import_id, path),
  FOREIGN KEY (import_id, workspace_id) REFERENCES app.page_import (id, workspace_id) ON DELETE CASCADE
);

-- One row per page and file of the collection, so that every step goes through a large one in parts.
CREATE TABLE app.page_import_item (
  import_id     uuid    NOT NULL,
  workspace_id  uuid    NOT NULL,
  -- From 1: the pages with every parent before its children, then the files, then the originals.
  number        integer NOT NULL,
  -- original: a Markdown file as it is, which only counts with keep_originals.
  kind          text    NOT NULL CHECK (kind IN ('page', 'file', 'original')),
  -- What identifies it in the source: the path of a file, or of the folder that a page stands for.
  path          text    NOT NULL,
  parent_number integer,
  -- The path of its content in app.page_import_content, NULL for a folder without one.
  content_path  text,
  sha256        text,
  -- The title of a page, or the name of a file.
  title         text    NOT NULL,
  -- As the source calls it, NULL when it names none.
  source_type   text,
  -- Why the content cannot be taken over, with code, line and limit.
  error         jsonb,
  -- Where its links go and which of them go nowhere (src/lib/import/pages/analyze.ts).
  links         jsonb,
  -- What the page will not hold as the file says it.
  notes         jsonb,

  -- The preview, NULL until it is made. It only counts while the import is previewed.
  outcome       text CHECK (outcome IN ('new', 'same', 'different', 'trashed', 'invalid')),
  result        jsonb,
  -- Version of the page or file and revision of the page in the preview, then those that overwriting
  -- made. Whatever has others was changed by somebody else.
  object_version  integer,
  object_revision integer,

  -- What the execution has to do next. It changes in the transaction that does it, so an execution
  -- goes on wherever it was interrupted. Contents come after all objects, because they refer to them.
  step          text    NOT NULL DEFAULT 'object' CHECK (step IN ('object', 'content', 'done')),
  -- What became of it, NULL until its first step. filled: an interrupted import left the page empty.
  executed      text CHECK (executed IN (
    'created', 'filled', 'unchanged', 'overwritten', 'trashed', 'rejected')),
  problems      jsonb   NOT NULL DEFAULT '[]',
  -- Whether a manager of the place chose it to be overwritten.
  overwrite     boolean NOT NULL DEFAULT false,
  -- How the page or file in Buketz compares with the source once the execution is over.
  comparison    jsonb,
  PRIMARY KEY (import_id, number),
  FOREIGN KEY (import_id, workspace_id) REFERENCES app.page_import (id, workspace_id) ON DELETE CASCADE,
  CHECK ((step = 'object') = (executed IS NULL))
);

-- What the last import of a source into a place decided whose execution began, for the next one to
-- start with.
-- Without it, a repeated import would put pages elsewhere or give them another type.
CREATE TABLE app.page_import_source (
  workspace_id    uuid    NOT NULL,
  place_id        uuid    NOT NULL,
  source          text    NOT NULL CHECK (source <> ''),
  strips_root     boolean NOT NULL,
  parent_id       uuid,
  type_mapping    jsonb   NOT NULL DEFAULT '[]',
  default_type_id uuid,
  keep_originals  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (place_id, source),
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id, workspace_id) REFERENCES app.page (id, workspace_id)
    ON DELETE SET NULL (parent_id),
  FOREIGN KEY (default_type_id, workspace_id) REFERENCES app.page_type (id, workspace_id)
);
CREATE INDEX page_import_source_parent_id_idx ON app.page_import_source (parent_id)
  WHERE parent_id IS NOT NULL;

-- Where an imported page or file comes from. It counts within one place: the same source imported
-- into another one makes pages of its own there. The entry goes with its page or file when that is
-- deleted for good or leaves the place, and stays while a page is in the trash.
--
-- It also holds what the last import wrote. Where the source says something else now, the source has
-- changed. Where the page or file is different now, somebody changed it in Buketz.
CREATE TABLE app.page_import_origin (
  workspace_id uuid        NOT NULL,
  place_id     uuid        NOT NULL,
  source       text        NOT NULL CHECK (source <> ''),
  -- As in app.page_import_item.
  kind         text        NOT NULL CHECK (kind IN ('page', 'file', 'original')),
  path         text        NOT NULL CHECK (path <> ''),
  page_id      uuid,
  file_id      uuid,
  -- Checksum of the content in the source, NULL when nothing was written, such as for a folder.
  sha256       text        CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- The title of a page, or the name of a file.
  title        text        NOT NULL,
  -- Only for a page. Not foreign keys: this is what was written, whatever became of it.
  type_id      uuid,
  parent_id    uuid,
  revision     integer,
  -- What its links became, the id by kind and target, such as {"page:a/b.md": "..."}, and null for
  -- one that stayed as text.
  links        jsonb       NOT NULL DEFAULT '{}',
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (place_id, source, kind, path),
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, workspace_id) REFERENCES app.file (id, workspace_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(page_id, file_id) = 1 AND (kind = 'page') = (page_id IS NOT NULL))
);
CREATE INDEX page_import_origin_page_id_idx ON app.page_import_origin (page_id) WHERE page_id IS NOT NULL;
CREATE INDEX page_import_origin_file_id_idx ON app.page_import_origin (file_id) WHERE file_id IS NOT NULL;

-- Definer: nobody deletes an entry otherwise.
CREATE FUNCTION app.forget_page_origin() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.page_import_origin WHERE page_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_forget_origin AFTER UPDATE OF place_id ON app.page
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.forget_page_origin();

-- Whether an earlier import made the page or file, also a file that the acting account must not learn
-- of: one that waits for the virus scan of somebody else or was blocked. Only the server may know.
CREATE FUNCTION app.page_origin_is_taken(place uuid, of_source text, of_kind text, of_path text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_place_permission(place, 'project.edit') AND EXISTS (
    SELECT 1 FROM app.page_import_origin o
     WHERE o.place_id = place AND o.source = of_source AND o.kind = of_kind AND o.path = of_path)
$$;

-- An import tells nobody of what it takes over. The content of a page is only told later, by
-- app.notify_page_content, so its last change counts as told, unless one before it still has to be.
-- Definer: nobody has rights at app.page_notified.
CREATE FUNCTION app.mute_page_content(of_page uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.page_notified AS n (page_id, revision)
  SELECT h.page_id, h.revision
    FROM app.page p JOIN app.page_head h ON h.page_id = p.id
   WHERE p.id = of_page AND app.has_place_permission(p.place_id, 'project.edit')
     AND current_setting('buketz.webhooks', true) = 'off'
     AND EXISTS (SELECT 1 FROM app.watch w WHERE w.page_id = of_page)
  ON CONFLICT (page_id) DO UPDATE SET revision = excluded.revision
    WHERE n.revision = excluded.revision - 1
$$;

-- As before, and the contents of an import on top: they are written like an upload and take its
-- place in app.page_import_content, until a version of a file takes theirs.
CREATE OR REPLACE FUNCTION app.queue_file_removal() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'file_version' OR (TG_TABLE_NAME = 'page_import_content'
    AND NOT EXISTS (SELECT 1 FROM app.file_version WHERE storage_key = OLD.storage_key)) THEN
    INSERT INTO app.file_removal (storage_key, due_at) VALUES (OLD.storage_key, now())
      ON CONFLICT DO NOTHING;
  ELSIF TG_TABLE_NAME = 'page_import_content' THEN
    NULL;
  -- A released upload is deleted too, after its version or content was added.
  ELSIF NOT EXISTS (SELECT 1 FROM app.file_version WHERE storage_key = OLD.storage_key)
    AND NOT EXISTS (SELECT 1 FROM app.page_import_content WHERE storage_key = OLD.storage_key) THEN
    INSERT INTO app.file_removal (storage_key, due_at)
      VALUES (OLD.storage_key, app.file_upload_until(OLD.created_at))
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_import_content_removal AFTER DELETE ON app.page_import_content
  FOR EACH ROW EXECUTE FUNCTION app.queue_file_removal();

ALTER TABLE app.page_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_import_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_import_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_import_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_import_origin ENABLE ROW LEVEL SECURITY;

CREATE POLICY page_import_select ON app.page_import FOR SELECT
  USING (created_by = (SELECT app.acting_account())
         AND created_by_token IS NOT DISTINCT FROM (SELECT app.acting_token())
         AND place_id IN (SELECT app.places_with_permission('project.edit')));
-- A base takes no pages.
CREATE POLICY page_import_insert ON app.page_import FOR INSERT
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.has_place_permission(place_id, 'project.edit')
              AND EXISTS (SELECT 1 FROM app.place p
                           WHERE p.id = place_id AND p.kind IN ('project', 'teamspace')));
CREATE POLICY page_import_update ON app.page_import FOR UPDATE
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token()
         AND app.has_place_permission(place_id, 'project.edit'))
  WITH CHECK (created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND app.has_place_permission(place_id, 'project.edit'));
CREATE POLICY page_import_delete ON app.page_import FOR DELETE
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token()
         AND app.has_place_permission(place_id, 'project.edit'));
-- The worker acts for no account when it cleans up. All it reaches are imports whose time is over,
-- and those of deleted accounts, whose rows stay.
CREATE POLICY page_import_over_select ON app.page_import FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL
         AND (expires_at <= now()
           OR created_by IN (SELECT u.id FROM app.auth_user u WHERE u.deleted_at IS NOT NULL)));
CREATE POLICY page_import_over_delete ON app.page_import FOR DELETE
  USING (app.acting_account() IS NULL
         AND (expires_at <= now()
           OR created_by IN (SELECT u.id FROM app.auth_user u WHERE u.deleted_at IS NOT NULL)));

-- The subselects are subject to the policies of app.page_import.
CREATE POLICY page_import_content_select ON app.page_import_content FOR SELECT
  USING (import_id IN (SELECT i.id FROM app.page_import i));
-- Only from a pending upload of whoever acts, so nobody can refer to the content of others.
CREATE POLICY page_import_content_insert ON app.page_import_content FOR INSERT
  WITH CHECK (import_id IN (SELECT i.id FROM app.page_import i)
              AND EXISTS (SELECT 1 FROM app.file_upload u
                           WHERE u.storage_key = page_import_content.storage_key));
CREATE POLICY page_import_content_delete ON app.page_import_content FOR DELETE
  USING (import_id IN (SELECT i.id FROM app.page_import i));

-- No delete policy: the rows go with their import.
CREATE POLICY page_import_item_select ON app.page_import_item FOR SELECT
  USING (import_id IN (SELECT i.id FROM app.page_import i));
CREATE POLICY page_import_item_insert ON app.page_import_item FOR INSERT
  WITH CHECK (import_id IN (SELECT i.id FROM app.page_import i));
CREATE POLICY page_import_item_update ON app.page_import_item FOR UPDATE
  USING (import_id IN (SELECT i.id FROM app.page_import i))
  WITH CHECK (import_id IN (SELECT i.id FROM app.page_import i));

CREATE POLICY page_import_source_select ON app.page_import_source FOR SELECT
  USING (place_id IN (SELECT app.places_with_permission('project.edit')));
CREATE POLICY page_import_source_insert ON app.page_import_source FOR INSERT
  WITH CHECK (app.has_place_permission(place_id, 'project.edit'));
CREATE POLICY page_import_source_update ON app.page_import_source FOR UPDATE
  USING (app.has_place_permission(place_id, 'project.edit'))
  WITH CHECK (app.has_place_permission(place_id, 'project.edit'));

-- Only for those who import: it holds paths of the source and what a page was called before. A page in
-- the trash they can open there. A file that waits for the virus scan or was blocked is only known to
-- whoever imported it, and so is its entry.
CREATE POLICY page_import_origin_select ON app.page_import_origin FOR SELECT
  USING (place_id IN (SELECT app.places_with_permission('project.edit'))
         AND (page_id IS NOT NULL OR EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id)));
CREATE POLICY page_import_origin_insert ON app.page_import_origin FOR INSERT
  WITH CHECK (
    app.has_place_permission(place_id, 'project.edit')
    AND (page_id IS NULL
      OR EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_id AND p.place_id = page_import_origin.place_id))
    AND (file_id IS NULL
      OR EXISTS (SELECT 1 FROM app.file f
                  WHERE f.id = file_id
                    AND COALESCE(f.project_id, f.teamspace_id) = page_import_origin.place_id))
  );
-- No delete policy: an entry goes with what it names.
CREATE POLICY page_import_origin_update ON app.page_import_origin FOR UPDATE
  USING (app.has_place_permission(place_id, 'project.edit'))
  WITH CHECK (
    app.has_place_permission(place_id, 'project.edit')
    AND (page_id IS NULL
      OR EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_id AND p.place_id = page_import_origin.place_id))
    AND (file_id IS NULL
      OR EXISTS (SELECT 1 FROM app.file f
                  WHERE f.id = file_id
                    AND COALESCE(f.project_id, f.teamspace_id) = page_import_origin.place_id))
  );
