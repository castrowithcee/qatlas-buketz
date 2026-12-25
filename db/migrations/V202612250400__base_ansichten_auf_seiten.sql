-- Views of a table for one place on a page, beside the named ones in app.base_view. Whoever sees the base
-- reads one, whoever may edit the page and sees the base makes and changes it. It stays when its block
-- goes, because undoing and earlier versions bring that back, and when its page goes, because a copied
-- block on another page still shows it. Only its table takes it along.

CREATE TABLE app.base_page_view (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  -- Never part of an answer: whoever sees the base may not know of the page.
  page_id      uuid,
  presentation text        NOT NULL CHECK (presentation IN ('table', 'list', 'gallery', 'board')),
  options      jsonb       NOT NULL
               CHECK (jsonb_typeof(options) = 'object' AND octet_length(options::text) <= 120000),
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (table_id, base_id, workspace_id)
    REFERENCES app.base_table_with_trash (id, base_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE SET NULL (page_id)
);
CREATE INDEX base_page_view_table_idx ON app.base_page_view (table_id);
CREATE INDEX base_page_view_page_idx ON app.base_page_view (page_id) WHERE page_id IS NOT NULL;
CREATE TRIGGER base_page_view_version BEFORE UPDATE ON app.base_page_view
  FOR EACH ROW WHEN (OLD.presentation <> NEW.presentation OR OLD.options <> NEW.options)
  EXECUTE FUNCTION app.count_version();

-- A view never changes its table or page, and nobody deletes one.
REVOKE UPDATE, DELETE ON app.base_page_view FROM buketz_app;
GRANT UPDATE (presentation, options) ON app.base_page_view TO buketz_app;

ALTER TABLE app.base_page_view ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_page_view_select ON app.base_page_view FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
         AND table_id NOT IN (SELECT app.deleted_base_tables()));
CREATE POLICY base_page_view_insert ON app.base_page_view FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.view')
              AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL
                             AND app.has_place_permission(p.place_id, 'project.edit')));
CREATE POLICY base_page_view_update ON app.base_page_view FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.view')
         AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL
                        AND app.has_place_permission(p.place_id, 'project.edit')));

-- How many views the page has, also those of bases that the acting account does not see. Null unless it may
-- edit the page.
CREATE FUNCTION app.count_base_page_views(page uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (SELECT count(*)::integer FROM app.base_page_view v WHERE v.page_id = p.id)
    FROM app.page p WHERE p.id = page AND app.has_place_permission(p.place_id, 'project.edit')
$$;
