-- Forms for one place on a page, beside the views in app.base_page_view and by the same rules: whoever sees the base
-- reads one, whoever may edit the page and sees the base makes and changes it, and only its table takes it along. A
-- page names it by its id alone, so whoever does not see the base learns neither its title nor its fields.

CREATE TABLE app.base_page_form (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  -- Never part of an answer: whoever sees the base may not know of the page.
  page_id      uuid,
  -- Title, fields, presets and thanks, as a form of an app has them.
  settings     jsonb       NOT NULL
               CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 120000),
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id) REFERENCES app.workspace (id) ON DELETE CASCADE,
  FOREIGN KEY (table_id, base_id, workspace_id)
    REFERENCES app.base_table_with_trash (id, base_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE SET NULL (page_id)
);
CREATE INDEX base_page_form_workspace_idx ON app.base_page_form (workspace_id);
CREATE INDEX base_page_form_table_idx ON app.base_page_form (table_id);
CREATE INDEX base_page_form_page_idx ON app.base_page_form (page_id) WHERE page_id IS NOT NULL;
CREATE TRIGGER base_page_form_version BEFORE UPDATE ON app.base_page_form
  FOR EACH ROW WHEN (OLD.settings <> NEW.settings) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER base_page_form_editors AFTER INSERT OR UPDATE ON app.base_page_form
  FOR EACH ROW EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER base_page_form_locked AFTER INSERT OR UPDATE OF settings ON app.base_page_form
  FOR EACH ROW WHEN (NEW.page_id IS NOT NULL) EXECUTE FUNCTION app.check_page_unlocked();

-- A form never changes its table or page, and nobody deletes one.
REVOKE UPDATE, DELETE ON app.base_page_form FROM buketz_app;
GRANT UPDATE (settings) ON app.base_page_form TO buketz_app;

ALTER TABLE app.base_page_form ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_page_form_select ON app.base_page_form FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
         AND table_id NOT IN (SELECT app.deleted_base_tables()));
CREATE POLICY base_page_form_insert ON app.base_page_form FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.view')
              AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL
                             AND app.has_place_permission(p.place_id, 'project.edit')));
CREATE POLICY base_page_form_update ON app.base_page_form FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.view')
         AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL
                        AND app.has_place_permission(p.place_id, 'project.edit')));

-- As app.count_base_page_views.
CREATE FUNCTION app.count_base_page_forms(page uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (SELECT count(*)::integer FROM app.base_page_form f WHERE f.page_id = p.id)
    FROM app.page p WHERE p.id = page AND app.has_place_permission(p.place_id, 'project.edit')
$$;
