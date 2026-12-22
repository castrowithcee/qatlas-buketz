-- Documents become pages: they lie in a place of any kind, form a tree and have a position in their
-- level. Existing documents keep id, versions and actors and become the top pages of their project.
--
-- The catalog of document types becomes that of page types.

ALTER TABLE app.document_type RENAME TO page_type;
ALTER TABLE app.page_type RENAME CONSTRAINT document_type_pkey TO page_type_pkey;
ALTER TABLE app.page_type RENAME CONSTRAINT document_type_workspace_id_fkey TO page_type_workspace_id_fkey;
ALTER TABLE app.page_type RENAME CONSTRAINT document_type_name_check TO page_type_name_check;
ALTER TABLE app.page_type RENAME CONSTRAINT document_type_id_workspace_id_key TO page_type_id_workspace_id_key;
ALTER INDEX app.document_type_order_idx RENAME TO page_type_order_idx;
ALTER TRIGGER document_type_version ON app.page_type RENAME TO page_type_version;
ALTER POLICY document_type_select ON app.page_type RENAME TO page_type_select;
ALTER POLICY document_type_insert ON app.page_type RENAME TO page_type_insert;
ALTER POLICY document_type_update ON app.page_type RENAME TO page_type_update;

CREATE OR REPLACE FUNCTION app.fill_catalogs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.task_status (workspace_id, name, position, category, is_default_done) VALUES
    (NEW.id, 'Offen', 1, 'open', false),
    (NEW.id, 'In Arbeit', 2, 'open', false),
    (NEW.id, 'Erledigt', 3, 'done', true),
    (NEW.id, 'Verworfen', 4, 'discarded', false);
  INSERT INTO app.task_type (workspace_id, name, position) VALUES
    (NEW.id, 'Aufgabe', 1),
    (NEW.id, 'Fehler', 2);
  INSERT INTO app.page_type (workspace_id, name, position) VALUES (NEW.id, 'Notiz', 1);
  RETURN NULL;
END;
$$;

DROP POLICY document_select ON app.document;
DROP POLICY document_insert ON app.document;
DROP POLICY document_update ON app.document;
DROP POLICY document_version_select ON app.document_version;
DROP POLICY document_version_insert ON app.document_version;

ALTER TABLE app.document RENAME TO page;
ALTER TABLE app.document_version RENAME TO page_version;
ALTER TABLE app.page RENAME COLUMN project_id TO place_id;
ALTER TABLE app.page_version RENAME COLUMN document_id TO page_id;

ALTER TABLE app.page RENAME CONSTRAINT document_pkey TO page_pkey;
ALTER TABLE app.page RENAME CONSTRAINT document_title_check TO page_title_check;
ALTER TABLE app.page RENAME CONSTRAINT document_id_workspace_id_key TO page_id_workspace_id_key;
ALTER TABLE app.page RENAME CONSTRAINT document_workspace_id_fkey TO page_workspace_id_fkey;
ALTER TABLE app.page RENAME CONSTRAINT document_type_id_workspace_id_fkey TO page_type_id_workspace_id_fkey;
ALTER TABLE app.page RENAME CONSTRAINT document_created_by_fkey TO page_created_by_fkey;
ALTER TABLE app.page RENAME CONSTRAINT document_created_by_token_fkey TO page_created_by_token_fkey;
ALTER TABLE app.page RENAME CONSTRAINT document_id_version_fkey TO page_id_version_fkey;
ALTER INDEX app.document_workspace_id_idx RENAME TO page_workspace_id_idx;
ALTER INDEX app.document_type_id_idx RENAME TO page_type_id_idx;
ALTER INDEX app.document_created_by_idx RENAME TO page_created_by_idx;
ALTER INDEX app.document_created_by_token_idx RENAME TO page_created_by_token_idx;
ALTER TABLE app.page_version RENAME CONSTRAINT document_version_pkey TO page_version_pkey;
ALTER TABLE app.page_version RENAME CONSTRAINT document_version_title_check TO page_version_title_check;
ALTER TABLE app.page_version RENAME CONSTRAINT document_version_number_check TO page_version_number_check;
ALTER TABLE app.page_version RENAME CONSTRAINT document_version_workspace_id_fkey TO page_version_workspace_id_fkey;
ALTER TABLE app.page_version
  RENAME CONSTRAINT document_version_document_id_workspace_id_fkey TO page_version_page_id_workspace_id_fkey;
ALTER TABLE app.page_version
  RENAME CONSTRAINT document_version_type_id_workspace_id_fkey TO page_version_type_id_workspace_id_fkey;
ALTER TABLE app.page_version RENAME CONSTRAINT document_version_created_by_fkey TO page_version_created_by_fkey;
ALTER TABLE app.page_version
  RENAME CONSTRAINT document_version_created_by_token_fkey TO page_version_created_by_token_fkey;
ALTER INDEX app.document_version_workspace_id_idx RENAME TO page_version_workspace_id_idx;
ALTER INDEX app.document_version_type_id_idx RENAME TO page_version_type_id_idx;
ALTER INDEX app.document_version_created_by_idx RENAME TO page_version_created_by_idx;
ALTER INDEX app.document_version_created_by_token_idx RENAME TO page_version_created_by_token_idx;

-- The place instead of the project. It goes with its place, as before with its project.
ALTER TABLE app.place ADD CONSTRAINT place_id_workspace_id_key UNIQUE (id, workspace_id);
ALTER TABLE app.page
  DROP CONSTRAINT document_project_id_workspace_id_fkey,
  ADD CONSTRAINT page_place_fkey FOREIGN KEY (place_id, workspace_id)
    REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  ADD COLUMN parent_id uuid,
  ADD COLUMN position numeric,
  ADD CONSTRAINT page_id_place_id_workspace_id_key UNIQUE (id, place_id, workspace_id);
DROP INDEX app.document_project_id_idx;

-- The order the list of documents had.
UPDATE app.page p SET position = o.n
  FROM (SELECT id, row_number() OVER (PARTITION BY place_id ORDER BY lower(title), id) AS n
          FROM app.page) o
 WHERE o.id = p.id;
ALTER TABLE app.page ALTER COLUMN position SET NOT NULL;

-- A parent lies in the same place and workspace. Deferrable, so that a subtree can change its place
-- row by row in one transaction.
ALTER TABLE app.page ADD CONSTRAINT page_parent_fkey FOREIGN KEY (parent_id, place_id, workspace_id)
  REFERENCES app.page (id, place_id, workspace_id) DEFERRABLE INITIALLY IMMEDIATE;

-- One level: the top pages of a place, or the children of a page.
CREATE INDEX page_top_idx ON app.page (place_id, position, id) WHERE parent_id IS NULL;
CREATE INDEX page_children_idx ON app.page (parent_id, position, id) WHERE parent_id IS NOT NULL;
CREATE INDEX page_place_id_idx ON app.page (place_id);

-- Orders the changes of the trees of a workspace: the position at the end of a level and moves,
-- which could otherwise close a cycle together. Before any lock of a page.
CREATE FUNCTION app.lock_page_tree(ws uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('page_tree:' || ws, 0)) $$;

-- Whether the place takes pages, false for an archived one. Holds the answer until the end of the
-- transaction. Definer: the row lock would need the right to change the project or teamspace.
CREATE FUNCTION app.place_is_open(p uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  archived timestamptz;
BEGIN
  SELECT archived_at INTO archived FROM app.project WHERE id = p FOR SHARE;
  IF NOT FOUND THEN
    SELECT archived_at INTO archived FROM app.teamspace WHERE id = p FOR SHARE;
  END IF;
  RETURN archived IS NULL;
END;
$$;

CREATE FUNCTION app.check_page() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.place_id <> OLD.place_id) AND NOT app.place_is_open(NEW.place_id) THEN
    RAISE EXCEPTION 'an archived place takes no page' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.parent_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
    IF TG_OP = 'UPDATE' THEN
      PERFORM app.lock_page_tree(NEW.workspace_id);
    END IF;
    IF EXISTS (
      WITH RECURSIVE above (id) AS (
        SELECT NEW.parent_id
        UNION
        SELECT p.parent_id FROM above a JOIN app.page p ON p.id = a.id WHERE p.parent_id IS NOT NULL
      )
      SELECT 1 FROM above WHERE id = NEW.id
    ) THEN
      RAISE EXCEPTION 'the page would be below itself' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER page_tree BEFORE INSERT OR UPDATE OF parent_id, place_id ON app.page
  FOR EACH ROW EXECUTE FUNCTION app.check_page();

CREATE POLICY page_select ON app.page FOR SELECT
  USING (place_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY page_insert ON app.page FOR INSERT
  WITH CHECK (
    app.has_place_permission(place_id, 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
-- A move to another place needs the right in both.
CREATE POLICY page_update ON app.page FOR UPDATE
  USING (app.has_place_permission(place_id, 'project.edit'))
  WITH CHECK (app.has_place_permission(place_id, 'project.edit'));

-- The subselects are subject to the policy of app.page. Earlier versions are history, which only
-- those see who may see that of the place. No update and no delete policy.
CREATE POLICY page_version_select ON app.page_version FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM app.page p
     WHERE p.id = page_id
       AND (p.version = number
         OR p.place_id IN (SELECT app.places_with_permission('project.history')))));
CREATE POLICY page_version_insert ON app.page_version FOR INSERT
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.page p
                 WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit'))
  );

-- Who follows the changes knows the same objects by their new names.
UPDATE app.change SET object_type = 'page' WHERE object_type = 'document';
UPDATE app.change SET object_type = 'page_type' WHERE object_type = 'document_type';
