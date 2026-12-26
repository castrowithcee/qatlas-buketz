-- A page shows a published app by its id. It gives no access: what a reader gets of the app follows app.app_access.

-- The apps of the workspace of a place that the acting account may open, as a page there names them. ids: only these,
-- else all of them by name, with wanted those whose name has that in it. pages: the ids of the pages that the account
-- gets. Whatever it may not open is missing, whatever the reason.
CREATE FUNCTION app.apps_on_page(of_place uuid, ids uuid[], wanted text DEFAULT NULL, most integer DEFAULT NULL)
  RETURNS TABLE (id uuid, name text, icon text, color text, address text, pages text[], is_private boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.name, f.icon, f.color, COALESCE(f.address, f.id::text),
         ARRAY(SELECT p.value ->> 'id' FROM jsonb_array_elements(s.shown -> 'pages') p), app.is_private_place(f.base_id)
    FROM (
      SELECT a.*, x.grants, x.manages, x.level
        FROM (
          -- In this order first, so that app.app_access is only asked until there are enough of them.
          SELECT b.id, b.name, b.icon, b.color, b.address, b.base_id, lower(b.name) AS sort_name
            FROM app.base_app b
           WHERE b.workspace_id = (SELECT pl.workspace_id FROM app.place pl WHERE pl.id = of_place)
             AND (b.id = ANY (ids)
                  OR ids IS NULL AND (b.base_id IN (SELECT app.places_with_permission('project.view'))
                                      OR b.id IN (SELECT g.id FROM app.granted_apps((
                                           SELECT pl.workspace_id FROM app.place pl WHERE pl.id = of_place)) g)))
             AND (wanted IS NULL OR strpos(lower(b.name), lower(wanted)) > 0)
           ORDER BY sort_name, b.id) a
       CROSS JOIN LATERAL app.app_access(a.id) x
       ORDER BY a.sort_name, a.id
       LIMIT most) f
   CROSS JOIN LATERAL (SELECT app.shown_app(f.id, f.grants, f.manages, f.level = 'edit') AS shown) s
   WHERE s.shown IS NOT NULL
   ORDER BY f.sort_name, f.id
$$;

-- As app.note_purged does for everything else that a page names, so that it says what is gone for good. Nobody may learn
-- of an app that was never published, nor in the workspace of one in a personal area.
CREATE FUNCTION app.note_purged_app() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = OLD.id) THEN
    INSERT INTO app.purged (id, workspace_id, private_ids)
      VALUES (OLD.id, OLD.workspace_id,
              -- With its base also the place is gone, which that one has noted.
              COALESCE((SELECT p.private_ids FROM app.purged p WHERE p.id = OLD.base_id),
                       CASE WHEN app.is_private_place(OLD.base_id) THEN ARRAY[OLD.base_id] END))
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER base_app_note_purged BEFORE DELETE ON app.base_app
  FOR EACH ROW EXECUTE FUNCTION app.note_purged_app();
