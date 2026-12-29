-- A status carries a color of the palette, like labels. The ones there are keep the color their
-- sign shows: by category, and open ones by their place among the active open statuses.

ALTER TABLE app.task_status ADD COLUMN color text CHECK (color ~ '^[a-z]+$');

-- Nothing visible changes, so no new versions and nothing in the audit log.
ALTER TABLE app.task_status DISABLE TRIGGER USER;
WITH open_ones AS (
  SELECT id,
         row_number() OVER (PARTITION BY workspace_id ORDER BY position, id) AS place,
         count(*) OVER (PARTITION BY workspace_id) AS total
    FROM app.task_status
   WHERE category = 'open' AND active
)
UPDATE app.task_status s
   SET color = CASE
     WHEN s.category = 'done' THEN 'green'
     WHEN s.category = 'discarded' THEN 'gray'
     ELSE COALESCE(
       (SELECT CASE
          WHEN o.place = 1 THEN 'gray'
          WHEN o.place >= 3 AND o.place = o.total THEN 'orange'
          ELSE 'blue'
        END FROM open_ones o WHERE o.id = s.id),
       'blue')
   END;
ALTER TABLE app.task_status ENABLE TRIGGER USER;
ALTER TABLE app.task_status ALTER COLUMN color SET NOT NULL;

-- A status added without a color, also by the version of the app that does not know it yet, gets the
-- one of the sign it will have at the end of the catalog.
CREATE FUNCTION app.default_status_color() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.color IS NULL THEN
    NEW.color := CASE NEW.category
      WHEN 'done' THEN 'green'
      WHEN 'discarded' THEN 'gray'
      ELSE (SELECT CASE count(*) WHEN 0 THEN 'gray' WHEN 1 THEN 'blue' ELSE 'orange' END
              FROM app.task_status s
             WHERE s.workspace_id = NEW.workspace_id AND s.category = 'open' AND s.active)
    END;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_status_color BEFORE INSERT ON app.task_status
  FOR EACH ROW EXECUTE FUNCTION app.default_status_color();

-- The audit log tells of a changed color, as for labels.
DROP TRIGGER task_status_audit ON app.task_status;
DROP TRIGGER task_status_audit_changed ON app.task_status;
CREATE TRIGGER task_status_audit AFTER INSERT OR DELETE ON app.task_status
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_catalog('name', 'active', 'category', 'is_default_done', 'color');
CREATE TRIGGER task_status_audit_changed AFTER UPDATE OF name, active, category, is_default_done, color
  ON app.task_status
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_catalog('name', 'active', 'category', 'is_default_done', 'color');

-- As before, with colors and the status for review.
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
  INSERT INTO app.page_type (workspace_id, name, position) VALUES (NEW.id, 'Notiz', 1);
  INSERT INTO app.project_status (workspace_id, name, position, color) VALUES
    (NEW.id, 'Neu', 1, 'gray'),
    (NEW.id, 'Im Plan', 2, 'green'),
    (NEW.id, 'Gefährdet', 3, 'orange'),
    (NEW.id, 'Abgeschlossen', 4, 'blue');
  RETURN NULL;
END;
$$;
