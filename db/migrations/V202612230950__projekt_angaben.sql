-- What a project says about itself: status, lead, period, color, description and links. The status
-- comes from a catalog of the workspace like the others.

CREATE TABLE app.project_status (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  position     numeric     NOT NULL,
  active       boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  color        text        NOT NULL CHECK (color ~ '^[a-z]+$'),
  UNIQUE (id, workspace_id)
);
CREATE INDEX project_status_order_idx ON app.project_status (workspace_id, position, id);
CREATE TRIGGER project_status_version BEFORE UPDATE ON app.project_status
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.project_status ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_status_select ON app.project_status FOR SELECT
  USING (app.is_workspace_member(workspace_id));
CREATE POLICY project_status_insert ON app.project_status FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));
CREATE POLICY project_status_update ON app.project_status FOR UPDATE
  USING (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'))
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));

-- As before, and the statuses of projects.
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
  INSERT INTO app.project_status (workspace_id, name, position, color) VALUES
    (NEW.id, 'Neu', 1, 'gray'),
    (NEW.id, 'Im Plan', 2, 'green'),
    (NEW.id, 'Gefährdet', 3, 'orange'),
    (NEW.id, 'Abgeschlossen', 4, 'blue');
  RETURN NULL;
END;
$$;

-- The same for the workspaces that exist already, with their entries in the sequence.
WITH added AS (
  INSERT INTO app.project_status (workspace_id, name, position, color)
  SELECT w.id, s.name, s.position, s.color
    FROM app.workspace w
   CROSS JOIN (VALUES ('Neu', 1, 'gray'), ('Im Plan', 2, 'green'), ('Gefährdet', 3, 'orange'),
                      ('Abgeschlossen', 4, 'blue')) AS s (name, position, color)
  RETURNING id, workspace_id
)
SELECT app.append_change(a.workspace_id, NULL, 'project_status', a.id, 'upsert', 1, NULL)
  FROM (SELECT * FROM added ORDER BY workspace_id, id) a;

-- The foreign key with the workspace keeps a status of another workspace out. The lead is checked
-- by a trigger, because a member can also be one through a group.
ALTER TABLE app.project
  ADD COLUMN status_id   uuid,
  ADD COLUMN lead_id     uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN start_date  date,
  ADD COLUMN target_date date,
  ADD COLUMN color       text CHECK (color ~ '^[a-z]+$'),
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 100000),
  -- [{"label": …, "url": …}], web addresses only.
  ADD COLUMN web_links   jsonb NOT NULL DEFAULT '[]',
  ADD CONSTRAINT project_status_fkey FOREIGN KEY (status_id, workspace_id)
    REFERENCES app.project_status (id, workspace_id),
  ADD CONSTRAINT project_period_check CHECK (target_date >= start_date),
  ADD CONSTRAINT project_web_links_check CHECK (
    jsonb_typeof(web_links) = 'array'
    AND jsonb_array_length(web_links) <= 20
    AND jsonb_array_length(web_links)
      = jsonb_array_length(jsonb_path_query_array(web_links, '$[*] ? (@.url like_regex "^https?://" flag "i")'))
  );
CREATE INDEX project_lead_id_idx ON app.project (lead_id) WHERE lead_id IS NOT NULL;

-- Who is a member of a project: a role there, own or through a group, and a membership of the
-- workspace. An owner without a role is none. Asked by who sees the project.
CREATE FUNCTION app.project_member_accounts(p uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT pp.user_id
    FROM app.place_people(p) pp
    JOIN app.place pl ON pl.id = p AND pl.kind = 'project'
    JOIN app.workspace_member wm ON wm.workspace_id = pl.workspace_id AND wm.user_id = pp.user_id
   WHERE app.has_place_permission(p, 'project.view')
$$;

-- The operations refuse anybody else with a reason, under app.lock_assignee. This binds the column
-- also past them.
CREATE FUNCTION app.check_project_lead() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.lead_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.lead_id IS NOT DISTINCT FROM OLD.lead_id) THEN
    RETURN NEW;
  END IF;
  PERFORM app.lock_assignee(NEW.lead_id);
  IF NOT EXISTS (
    SELECT 1 FROM app.place_roles(NEW.lead_id) r
      JOIN app.workspace_member wm ON wm.workspace_id = r.workspace_id AND wm.user_id = NEW.lead_id
     WHERE r.place_id = NEW.id AND r.workspace_id = NEW.workspace_id
  ) THEN
    RAISE EXCEPTION 'the lead is a member of the project'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'project_lead_member';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_lead BEFORE INSERT OR UPDATE OF lead_id ON app.project
  FOR EACH ROW EXECUTE FUNCTION app.check_project_lead();

-- The lead empties when the membership ends, by whatever way. First the rows of the projects are
-- locked, before the sequence of the workspace is, then the lead goes after the statement, when
-- every role that ends with it is gone. The accounts are locked by the triggers that sort before,
-- so that two ways ending at once see each other.
CREATE FUNCTION app.lock_project_lead() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'place_member' THEN
    PERFORM 1 FROM app.project p
      WHERE p.id = OLD.place_id AND p.lead_id = OLD.user_id FOR NO KEY UPDATE;
  ELSIF TG_TABLE_NAME = 'account_group_member' THEN
    PERFORM 1 FROM app.project p
      WHERE p.lead_id = OLD.user_id
        AND EXISTS (SELECT 1 FROM app.place_group pg WHERE pg.group_id = OLD.group_id AND pg.place_id = p.id)
      ORDER BY p.id FOR NO KEY UPDATE;
  ELSE
    PERFORM 1 FROM app.project p
      WHERE p.id = OLD.place_id
        AND p.lead_id IN (SELECT gm.user_id FROM app.account_group_member gm WHERE gm.group_id = OLD.group_id)
      FOR NO KEY UPDATE;
  END IF;
  RETURN OLD;
END;
$$;

CREATE FUNCTION app.release_project_lead() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone record;
BEGIN
  FOR gone IN
    UPDATE app.project p SET lead_id = NULL
     WHERE p.workspace_id IN (SELECT c.workspace_id FROM changed c)
       AND p.lead_id IS NOT NULL
       -- Not a project or a workspace that is being deleted.
       AND EXISTS (SELECT 1 FROM app.place pl WHERE pl.id = p.id)
       AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = p.workspace_id)
       AND NOT EXISTS (
         SELECT 1 FROM app.place_roles(p.lead_id) r
           JOIN app.workspace_member wm ON wm.workspace_id = r.workspace_id AND wm.user_id = p.lead_id
          WHERE r.place_id = p.id)
    RETURNING p.id, p.workspace_id, p.version
  LOOP
    PERFORM app.append_change(gone.workspace_id, gone.id, 'project', gone.id, 'upsert', gone.version, NULL);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER place_member_lead_lock BEFORE DELETE ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.lock_project_lead();
CREATE TRIGGER account_group_member_lead_lock BEFORE DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.lock_project_lead();
CREATE TRIGGER place_group_lead_lock BEFORE DELETE ON app.place_group
  FOR EACH ROW EXECUTE FUNCTION app.lock_project_lead();
CREATE TRIGGER place_member_lead_release AFTER DELETE ON app.place_member
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.release_project_lead();
CREATE TRIGGER account_group_member_lead_release AFTER DELETE ON app.account_group_member
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.release_project_lead();
CREATE TRIGGER place_group_lead_release AFTER DELETE ON app.place_group
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.release_project_lead();
