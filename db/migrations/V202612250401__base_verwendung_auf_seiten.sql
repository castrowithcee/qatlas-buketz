-- Which pages show a base. Derived from their content by the job that follows it, like app.page_file_usage.

CREATE TABLE app.page_base_usage (
  page_id      uuid NOT NULL,
  workspace_id uuid NOT NULL,
  base_id      uuid NOT NULL,
  PRIMARY KEY (page_id, base_id),
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX page_base_usage_base_idx ON app.page_base_usage (base_id, page_id);

ALTER TABLE app.page_base_usage ENABLE ROW LEVEL SECURITY;
-- The subselect is subject to the policies of the page. No policy for writing: only app.set_page_base_usages does.
CREATE POLICY page_base_usage_select ON app.page_base_usage FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
         AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL));
CREATE POLICY page_base_usage_not_shared ON app.page_base_usage AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');

CREATE FUNCTION app.set_page_base_usages(of_page uuid, bases uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
BEGIN
  SELECT p.workspace_id, p.place_id INTO found_page FROM app.page p WHERE p.id = of_page;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.acting_account() IS NOT NULL
     AND NOT app.may_write_page(of_page, found_page.place_id) THEN
    RAISE EXCEPTION 'may not edit the page' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- First, as deleting a base for good does: otherwise the two wait for each other.
  PERFORM 1 FROM app.base b WHERE b.id = ANY (bases) ORDER BY b.id FOR KEY SHARE;
  DELETE FROM app.page_base_usage u WHERE u.page_id = of_page AND u.base_id <> ALL (bases);
  INSERT INTO app.page_base_usage (page_id, workspace_id, base_id)
    SELECT of_page, b.workspace_id, b.id FROM app.base b
     WHERE b.id = ANY (bases) AND b.workspace_id = found_page.workspace_id
    ON CONFLICT DO NOTHING;
END;
$$;

-- How many pages show the base that the acting account does not see. Pages in personal areas are not counted.
CREATE FUNCTION app.count_hidden_base_pages(base uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(base, 'project.view') THEN (
    SELECT count(*)::integer
      FROM app.page_base_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
     WHERE u.base_id = base
       AND p.place_id NOT IN (SELECT app.places_with_permission('project.view'))
       AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id)
  ) ELSE 0 END
$$;
