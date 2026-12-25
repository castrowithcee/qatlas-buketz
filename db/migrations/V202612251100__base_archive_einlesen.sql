-- An import into a base also takes an archive: the contents of its files wait beside the upload until the
-- execution hands them over to files of the base, and what became of its files and folders is found again.

ALTER TABLE app.base_import_content
  DROP CONSTRAINT base_import_content_import_id_key,
  -- Id of the file in the source, NULL for what was uploaded. All of the following belongs to such a file.
  ADD COLUMN origin_id    text,
  -- By its content alone.
  ADD COLUMN content_type text,
  -- Of the file that an earlier import made, as the preview found it. Whatever has another version by now
  -- was changed by somebody else.
  ADD COLUMN file_version integer,
  -- Whether a manager of the base chose everything that differs.
  ADD COLUMN overwrite    boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT base_import_content_origin_key UNIQUE NULLS NOT DISTINCT (import_id, origin_id),
  ADD CHECK ((origin_id IS NULL) = (content_type IS NULL));

-- Not the storage key: a content only comes from a pending upload of whoever acts.
REVOKE UPDATE ON app.base_import_content FROM buketz_app;
GRANT UPDATE (file_version, overwrite) ON app.base_import_content TO buketz_app;
CREATE POLICY base_import_content_update ON app.base_import_content FOR UPDATE
  USING (import_id IN (SELECT i.id FROM app.base_import i))
  WITH CHECK (import_id IN (SELECT i.id FROM app.base_import i));

-- Files attached to the entries themselves come after the entries, in transactions of their own: what
-- locks entries and files must not have told of a change before.
ALTER TABLE app.base_import_item
  DROP CONSTRAINT base_import_item_step_check,
  ADD CONSTRAINT base_import_item_step_check CHECK (step IN ('entry', 'files', 'links', 'done'));

-- A file or folder of the source counts within the source alone. A file keeps its row when it leaves the
-- base, because the entries still name it.
ALTER TABLE app.base_import_origin
  ADD COLUMN file_id   uuid REFERENCES app.file (id) ON DELETE CASCADE,
  ADD COLUMN folder_id uuid REFERENCES app.file_folder (id) ON DELETE CASCADE,
  DROP CONSTRAINT base_import_origin_kind_check,
  DROP CONSTRAINT base_import_origin_check,
  DROP CONSTRAINT base_import_origin_check1,
  ADD CONSTRAINT base_import_origin_kind_check
    CHECK (kind IN ('table', 'field', 'option', 'entry', 'file', 'folder')),
  ADD CONSTRAINT base_import_origin_object_check
    CHECK (num_nonnulls(table_id, field_id, option_id, entry_id, file_id, folder_id) = 1
      AND (kind = 'table') = (table_id IS NOT NULL) AND (kind = 'field') = (field_id IS NOT NULL)
      AND (kind = 'option') = (option_id IS NOT NULL) AND (kind = 'entry') = (entry_id IS NOT NULL)
      AND (kind = 'file') = (file_id IS NOT NULL) AND (kind = 'folder') = (folder_id IS NOT NULL)),
  ADD CONSTRAINT base_import_origin_within_check
    CHECK ((kind IN ('table', 'file', 'folder')) = (origin_table = '')
      AND (kind = 'option') = (origin_field <> ''));
CREATE INDEX base_import_origin_file_id_idx ON app.base_import_origin (file_id) WHERE file_id IS NOT NULL;
CREATE INDEX base_import_origin_folder_id_idx ON app.base_import_origin (folder_id) WHERE folder_id IS NOT NULL;

-- As before, and the subselects keep a file and a folder of another place out as well.
ALTER POLICY base_import_origin_insert ON app.base_import_origin
  WITH CHECK (app.has_place_permission(base_id, 'project.edit') AND CASE kind
    WHEN 'table' THEN EXISTS (SELECT 1 FROM app.base_table t
                               WHERE t.id = table_id AND t.base_id = base_import_origin.base_id)
    WHEN 'field' THEN EXISTS (SELECT 1 FROM app.base_field f
                               WHERE f.id = field_id AND f.base_id = base_import_origin.base_id)
    WHEN 'option' THEN EXISTS (SELECT 1 FROM app.base_field_option o
                                WHERE o.id = option_id AND o.base_id = base_import_origin.base_id)
    WHEN 'file' THEN EXISTS (SELECT 1 FROM app.file f
                              WHERE f.id = file_id AND f.base_id = base_import_origin.base_id)
    WHEN 'folder' THEN EXISTS (SELECT 1 FROM app.file_folder d
                                WHERE d.id = folder_id AND d.place_id = base_import_origin.base_id)
    ELSE EXISTS (SELECT 1 FROM app.base_entry e
                  WHERE e.id = entry_id AND e.base_id = base_import_origin.base_id) END);
ALTER POLICY base_import_origin_update ON app.base_import_origin
  WITH CHECK (app.has_place_permission(base_id, 'project.edit') AND CASE kind
    WHEN 'table' THEN EXISTS (SELECT 1 FROM app.base_table t
                               WHERE t.id = table_id AND t.base_id = base_import_origin.base_id)
    WHEN 'field' THEN EXISTS (SELECT 1 FROM app.base_field f
                               WHERE f.id = field_id AND f.base_id = base_import_origin.base_id)
    WHEN 'option' THEN EXISTS (SELECT 1 FROM app.base_field_option o
                                WHERE o.id = option_id AND o.base_id = base_import_origin.base_id)
    WHEN 'file' THEN EXISTS (SELECT 1 FROM app.file f
                              WHERE f.id = file_id AND f.base_id = base_import_origin.base_id)
    WHEN 'folder' THEN EXISTS (SELECT 1 FROM app.file_folder d
                                WHERE d.id = folder_id AND d.place_id = base_import_origin.base_id)
    ELSE EXISTS (SELECT 1 FROM app.base_entry e
                  WHERE e.id = entry_id AND e.base_id = base_import_origin.base_id) END);

-- As before, but a version of a file can take the content of an import into a base as well.
CREATE OR REPLACE FUNCTION app.queue_file_removal() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'file_version' OR (TG_TABLE_NAME IN ('page_import_content', 'base_import_content')
    AND NOT EXISTS (SELECT 1 FROM app.file_version WHERE storage_key = OLD.storage_key)) THEN
    INSERT INTO app.file_removal (storage_key, due_at) VALUES (OLD.storage_key, now())
      ON CONFLICT DO NOTHING;
  ELSIF TG_TABLE_NAME IN ('page_import_content', 'base_import_content') THEN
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
