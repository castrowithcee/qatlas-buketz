-- Looking into the bases of a personal area. An entry of the log names the base, one of its tables with the
-- entries in it, or a single entry. The right it gives ends at the base: what a link, a lookup or a formula finds
-- in another place counts with the rights that whoever inspects has there without the inspection.

ALTER TABLE app.inspection_event
  DROP CONSTRAINT inspection_event_object_kind_check,
  ADD CONSTRAINT inspection_event_object_kind_check CHECK (object_kind IN (
    'area', 'project', 'page', 'task', 'board', 'file', 'base', 'base_table', 'base_entry'));

CREATE OR REPLACE FUNCTION app.places_of_area(area uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pl.id FROM app.place pl
   WHERE (pl.id = area OR pl.area_id = area) AND NOT app.is_place_trashed(pl.id)
$$;

CREATE OR REPLACE FUNCTION app.inspected_places() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id
    FROM app.inspection_event e
    JOIN app.inspection i ON i.id = e.inspection_id
   CROSS JOIN LATERAL app.places_of_area(i.area_id) p (id)
   WHERE e.id = NULLIF(current_setting('buketz.inspection_access', true), '')::uuid
     AND current_setting('transaction_read_only') = 'on'
     AND app.acting_token() IS NULL
     AND e.kind = 'object_opened' AND e.at > statement_timestamp() - interval '10 minutes'
     AND e.written_in IS DISTINCT FROM pg_current_xact_id_if_assigned()
     AND e.account_id = app.acting_account() AND i.account_id = e.account_id
     AND i.state = 'open' AND app.inspection_lapsed(i) IS NULL
     AND CASE e.object_kind
           WHEN 'area' THEN true
           WHEN 'project' THEN p.id = e.object_id
           WHEN 'base' THEN p.id = e.object_id
           WHEN 'base_table' THEN p.id = (SELECT x.base_id FROM app.base_table x WHERE x.id = e.object_id)
           WHEN 'base_entry' THEN p.id = (SELECT x.base_id FROM app.base_entry x WHERE x.id = e.object_id)
           WHEN 'page' THEN p.id = (SELECT x.place_id FROM app.page x WHERE x.id = e.object_id)
           WHEN 'board' THEN p.id = (SELECT x.place_id FROM app.board x WHERE x.id = e.object_id)
           WHEN 'file' THEN p.id = (SELECT x.place_id FROM app.file x WHERE x.id = e.object_id)
           WHEN 'task' THEN EXISTS (SELECT 1 FROM app.task_project tp
                                     WHERE tp.task_id = e.object_id AND tp.project_id = p.id AND tp.grants)
           ELSE false END
     -- Whoever is invited there has the place already.
     AND NOT app.account_has_place_permission(e.account_id, p.id, 'project.view')
$$;

-- As before. A project and a base each only as what they are.
CREATE OR REPLACE FUNCTION app.is_in_area(area uuid, what text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN what = 'area' THEN object = area
    WHEN what IN ('project', 'base')
      THEN EXISTS (SELECT 1 FROM app.place pl WHERE pl.id = object AND pl.kind = what
                      AND pl.id IN (SELECT app.places_of_area(area)))
    WHEN what = 'base_table'
      THEN EXISTS (SELECT 1 FROM app.base_table t WHERE t.id = object AND t.base_id IN (SELECT app.places_of_area(area)))
    WHEN what = 'base_entry'
      THEN EXISTS (SELECT 1 FROM app.base_entry e WHERE e.id = object AND NOT app.is_base_entry_gone(e.id)
                      AND e.base_id IN (SELECT app.places_of_area(area)))
    WHEN what = 'page' THEN EXISTS (SELECT 1 FROM app.page p WHERE p.id = object AND p.deleted_at IS NULL
                                       AND p.place_id IN (SELECT app.places_of_area(area)))
    WHEN what = 'board' THEN EXISTS (SELECT 1 FROM app.board b WHERE b.id = object AND b.deleted_at IS NULL
                                        AND b.place_id IN (SELECT app.places_of_area(area)))
    WHEN what = 'file' THEN EXISTS (SELECT 1 FROM app.file f WHERE f.id = object AND f.deleted_at IS NULL
                                       AND f.place_id IN (SELECT app.places_of_area(area)))
    -- One of the team that an own project only shows is none of the area.
    WHEN what = 'task' THEN EXISTS (SELECT 1 FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
                                     WHERE t.id = object AND t.deleted_at IS NULL
                                       AND tp.project_id IN (SELECT app.places_of_area(area)))
    ELSE false END
$$;
