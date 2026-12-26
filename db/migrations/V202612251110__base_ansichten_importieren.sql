-- An import into a base also adds the saved views of its source. A view counts within its table in the source.
-- Unlike everything else its row stays without it: a view has no trash that would tell that somebody deleted it,
-- and an import does not bring back what is deleted.

ALTER TABLE app.base_import_origin
  ADD COLUMN view_id uuid REFERENCES app.base_view (id) ON DELETE SET NULL,
  DROP CONSTRAINT base_import_origin_kind_check,
  DROP CONSTRAINT base_import_origin_object_check,
  ADD CONSTRAINT base_import_origin_kind_check
    CHECK (kind IN ('table', 'field', 'option', 'entry', 'file', 'folder', 'view')),
  ADD CONSTRAINT base_import_origin_object_check
    CHECK (num_nonnulls(table_id, field_id, option_id, entry_id, file_id, folder_id) = (kind <> 'view')::integer
      AND (kind = 'table') = (table_id IS NOT NULL) AND (kind = 'field') = (field_id IS NOT NULL)
      AND (kind = 'option') = (option_id IS NOT NULL) AND (kind = 'entry') = (entry_id IS NOT NULL)
      AND (kind = 'file') = (file_id IS NOT NULL) AND (kind = 'folder') = (folder_id IS NOT NULL)
      AND (kind = 'view' OR view_id IS NULL));
CREATE INDEX base_import_origin_view_id_idx ON app.base_import_origin (view_id) WHERE view_id IS NOT NULL;

-- As before, and a view that the actor sees.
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
    WHEN 'view' THEN EXISTS (SELECT 1 FROM app.base_view v
                              WHERE v.id = view_id AND v.base_id = base_import_origin.base_id)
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
    WHEN 'view' THEN EXISTS (SELECT 1 FROM app.base_view v
                              WHERE v.id = view_id AND v.base_id = base_import_origin.base_id)
    ELSE EXISTS (SELECT 1 FROM app.base_entry e
                  WHERE e.id = entry_id AND e.base_id = base_import_origin.base_id) END);
