-- Pages carry labels of the same catalog as tasks instead of one type. Here every page type gets its label.
--
-- app.page_type stays for now, because an older version of the app still runs during the update, and for clients of
-- the API that send and read types. It names the label that a type became. Null: the type that every workspace came
-- with. Nobody chose it, so it becomes no label and its pages have none.

ALTER TABLE app.page_type
  ADD COLUMN label_id uuid,
  ADD CONSTRAINT page_type_label_fkey FOREIGN KEY (label_id, workspace_id) REFERENCES app.label (id, workspace_id);
CREATE INDEX page_type_label_id_idx ON app.page_type (label_id);

-- The label with the name of a type, a new one at the end of the catalog when there is none. Internal.
CREATE FUNCTION app.label_for_page_type(ws uuid, type_name text, is_active boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_label uuid;
BEGIN
  -- The lock of src/lib/catalogs.
  PERFORM pg_advisory_xact_lock(hashtextextended('label:' || ws, 0));
  SELECT l.id INTO found_label FROM app.label l
   WHERE l.workspace_id = ws AND lower(btrim(l.name)) = lower(btrim(type_name))
   ORDER BY l.active DESC, l.position, l.id LIMIT 1;
  IF found_label IS NULL THEN
    INSERT INTO app.label (workspace_id, name, position, active, color)
    SELECT ws, btrim(type_name), COALESCE(max(l.position), 0) + 1, is_active, 'gray'
      FROM app.label l WHERE l.workspace_id = ws
    RETURNING id INTO found_label;
  ELSIF is_active THEN
    -- Whoever still chooses the type can only choose an active label.
    UPDATE app.label l SET active = true WHERE l.id = found_label AND NOT l.active;
  END IF;
  RETURN found_label;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.label_for_page_type(uuid, text, boolean) FROM PUBLIC;

DO $$
DECLARE
  its record;
BEGIN
  -- Active ones first: they share a label with an inactive one of the same name.
  FOR its IN
    SELECT t.id, t.workspace_id, t.name, t.active FROM app.page_type t
     WHERE NOT (t.name = 'Notiz' AND t.id = (
       SELECT o.id FROM app.page_type o WHERE o.workspace_id = t.workspace_id
        ORDER BY o.created_at, o.position, o.id LIMIT 1))
     ORDER BY t.workspace_id, t.active DESC, t.position, t.id
  LOOP
    UPDATE app.page_type t SET label_id = app.label_for_page_type(its.workspace_id, its.name, its.active)
     WHERE t.id = its.id;
  END LOOP;
END;
$$;

-- Temporary, goes with app.page_type: an older version of the app still adds types during the update.
CREATE FUNCTION app.give_page_type_label() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.label_id := app.label_for_page_type(NEW.workspace_id, NEW.name, NEW.active);
  RETURN NEW;
END;
$$;
CREATE TRIGGER page_type_label BEFORE INSERT ON app.page_type
  FOR EACH ROW WHEN (NEW.label_id IS NULL) EXECUTE FUNCTION app.give_page_type_label();

-- As before, without a page type.
CREATE OR REPLACE FUNCTION app.fill_catalogs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.task_status (workspace_id, name, position, category, is_default_done, color) VALUES
    (NEW.id, 'Offen', 1, 'open', false, 'gray'),
    (NEW.id, 'In Arbeit', 2, 'open', false, 'blue'),
    (NEW.id, 'In Prüfung', 3, 'open', false, 'orange'),
    (NEW.id, 'Erledigt', 4, 'done', true, 'green'),
    (NEW.id, 'Verworfen', 5, 'discarded', false, 'gray');
  INSERT INTO app.task_type (workspace_id, name, position) VALUES
    (NEW.id, 'Aufgabe', 1),
    (NEW.id, 'Fehler', 2);
  INSERT INTO app.project_status (workspace_id, name, position, color) VALUES
    (NEW.id, 'Neu', 1, 'gray'),
    (NEW.id, 'Im Plan', 2, 'green'),
    (NEW.id, 'Gefährdet', 3, 'orange'),
    (NEW.id, 'Abgeschlossen', 4, 'blue');
  RETURN NULL;
END;
$$;
