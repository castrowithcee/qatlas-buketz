-- Short ids of tasks, like WEB-12: the code of a project and a number that counts up in it.
--
-- A task gets a number in every project it comes into and keeps it for good, also after it left. Shown is that of the
-- project it was created in, to whoever sees that one. A code can name a customer, so a number is as hidden as its
-- project.
--
-- The next three migrations number what exists while the former version of the app goes on writing. Nothing here needs
-- anything of it: triggers give codes and numbers on every way.

-- Every code that a project ever had. It stays reserved until the project is deleted for good. area_id is the personal
-- area the project lies in: a code is unique in the team of a workspace, and in each of these areas.
CREATE TABLE app.project_code (
  project_id   uuid        NOT NULL,
  code         text        COLLATE "C" NOT NULL CHECK (code ~ '^[A-Z0-9]{2,6}$'),
  workspace_id uuid        NOT NULL,
  area_id      uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, code),
  -- Also finds a code without the workspace.
  CONSTRAINT project_code_unique UNIQUE NULLS NOT DISTINCT (code, workspace_id, area_id),
  -- Deferred, because the code comes before its project.
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (area_id, workspace_id) REFERENCES app.personal (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX project_code_area_id_idx ON app.project_code (area_id) WHERE area_id IS NOT NULL;

-- Only triggers and app.reserve_project_code write here.
REVOKE INSERT, UPDATE, DELETE ON app.project_code FROM buketz_app;
ALTER TABLE app.project_code ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_code_select ON app.project_code FOR SELECT
  USING (project_id IN (SELECT app.places_with_permission('project.view')));

-- The foreign keys follow once the existing tasks are numbered, see V202612290558.
CREATE TABLE app.task_number (
  project_id   uuid    NOT NULL,
  number       integer NOT NULL,
  task_id      uuid    NOT NULL,
  workspace_id uuid    NOT NULL,
  -- In the project the task was created in.
  is_origin    boolean NOT NULL,
  PRIMARY KEY (project_id, number),
  UNIQUE (task_id, project_id)
);
CREATE UNIQUE INDEX task_number_origin_idx ON app.task_number (task_id) WHERE is_origin;

REVOKE INSERT, UPDATE, DELETE ON app.task_number FROM buketz_app;
ALTER TABLE app.task_number ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_number_select ON app.task_number FOR SELECT
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id OFFSET 0));

ALTER TABLE app.project
  ADD COLUMN code text COLLATE "C",
  ADD COLUMN hides_short_ids boolean NOT NULL DEFAULT false;

-- The initials of several words, up to four, otherwise the first three letters. Digits stay out: 2024-12 is no id.
CREATE FUNCTION app.project_code_base(name text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE count(*) WHEN 0 THEN 'PRJ' WHEN 1 THEN left(min(w.word), 3)
              ELSE left(string_agg(left(w.word, 1), '' ORDER BY w.number), 4) END
    FROM (SELECT regexp_replace(s.word, '[^A-Z]', '', 'g') AS word, s.number
            FROM regexp_split_to_table(
                   upper(normalize(replace(replace(replace(replace(lower(name), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss'),
                                   NFKD) COLLATE "C"),
                   '[\s/_-]+') WITH ORDINALITY AS s (word, number)) w
   WHERE w.word <> ''
$$;

-- Reserves a free code for a project named so: WEB, WEB2, WEB3. A longer number shortens the letters.
CREATE FUNCTION app.claim_project_code(project uuid, ws uuid, area uuid, title text) RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  base CONSTANT text := app.project_code_base(title);
  made text := CASE WHEN length(base) > 1 THEN base ELSE base || '1' END;
  n    integer := 1;
BEGIN
  LOOP
    INSERT INTO app.project_code (project_id, code, workspace_id, area_id) VALUES (project, made, ws, area)
      ON CONFLICT DO NOTHING;
    IF FOUND THEN
      RETURN made;
    END IF;
    -- Behind those that begin alike, so that many projects of one name do not try all of them again.
    n := CASE WHEN n > 1 THEN n + 1 ELSE greatest(2, 1 + (
           SELECT count(*) FROM app.project_code c
            WHERE c.code LIKE base || '%' AND c.workspace_id = ws AND c.area_id IS NOT DISTINCT FROM area)) END;
    made := left(base, 6 - length(n::text)) || n;
  END LOOP;
END;
$$;

-- The code that a manager chose for the project, or one it had before. False when another project has it, also one
-- that the acting account does not see: the answer must not tell which.
CREATE FUNCTION app.reserve_project_code(project uuid, wanted text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token_is_read_only() OR NOT app.has_place_permission(project, 'project.manage') THEN
    RETURN false;
  END IF;
  INSERT INTO app.project_code (project_id, code, workspace_id, area_id)
    SELECT pl.id, wanted, pl.workspace_id, pl.area_id FROM app.place pl WHERE pl.id = project
    ON CONFLICT DO NOTHING;
  RETURN EXISTS (
    SELECT 1 FROM app.project_code c JOIN app.place pl ON pl.id = c.project_id
     WHERE c.project_id = project AND c.code = wanted AND c.area_id IS NOT DISTINCT FROM pl.area_id);
END;
$$;

CREATE FUNCTION app.give_project_code() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.code := app.claim_project_code(NEW.id, NEW.workspace_id, NULL, NEW.name);
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_code_given BEFORE INSERT ON app.project
  FOR EACH ROW WHEN (NEW.code IS NULL) EXECUTE FUNCTION app.give_project_code();

-- The counter of a project is a sequence of its own: only that gives a number without a lock until the commit, so
-- that no import holds up whoever adds a task. It stays when the project is deleted for good: dropping it would break
-- a backup that runs at the same time, and an unused one costs 8 kB.
CREATE FUNCTION app.task_number_sequence(project uuid) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT 'app.task_number_' || replace(project::text, '-', '') $$;

CREATE FUNCTION app.add_task_number_sequence(project uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  EXECUTE 'CREATE SEQUENCE ' || app.task_number_sequence(project) || ' AS integer';
  EXECUTE 'REVOKE ALL ON SEQUENCE ' || app.task_number_sequence(project) || ' FROM buketz_app';
END;
$$;

CREATE FUNCTION app.count_project_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.add_task_number_sequence(NEW.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_task_counter AFTER INSERT ON app.project
  FOR EACH ROW EXECUTE FUNCTION app.count_project_tasks();

-- Numbers the tasks that came into a project, in the order they have there. One that was in it before keeps its
-- number. Without another project it is new, and of several it starts in at once one of the team is its origin.
CREATE FUNCTION app.number_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.task_number (project_id, number, task_id, workspace_id, is_origin)
    SELECT c.project_id, nextval(app.task_number_sequence(c.project_id)::regclass), c.task_id, c.workspace_id, c.is_origin
      FROM (SELECT a.project_id, a.task_id, a.workspace_id,
                   row_number() OVER (PARTITION BY a.task_id ORDER BY pl.area_id IS NOT NULL, a.position) = 1
                     AND NOT EXISTS (SELECT 1 FROM app.task_number n WHERE n.task_id = a.task_id)
                     AND NOT EXISTS (
                       SELECT 1 FROM app.task_project o
                        WHERE o.task_id = a.task_id
                          -- Not asked by the task, which would read all that were added for each of them.
                          AND (o.task_id, o.project_id) NOT IN (SELECT x.task_id, x.project_id FROM added x)) AS is_origin
              FROM added a JOIN app.place pl ON pl.id = a.project_id
             WHERE NOT EXISTS (SELECT 1 FROM app.task_number n
                                WHERE n.task_id = a.task_id AND n.project_id = a.project_id)
             ORDER BY a.position) c
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

-- As before, and the project gets a code of the area.
CREATE OR REPLACE FUNCTION app.create_own_project(ws uuid, project uuid, title text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area uuid;
BEGIN
  IF app.acting_token_is_read_only() OR NOT app.has_workspace_permission(ws, 'personal.use') THEN
    RETURN false;
  END IF;
  area := app.open_personal(ws);
  IF area IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.project (id, workspace_id, name, code)
    VALUES (project, ws, title, app.claim_project_code(project, ws, area, title));
  UPDATE app.place SET area_id = area WHERE id = project;
  PERFORM app.append_change(ws, project, 'project', project, 'access_gained', NULL, app.acting_account());
  RETURN true;
END;
$$;

-- Handed over to the team, a project takes along the codes that are free there. One that is not still leads to its
-- tasks as long as the area exists, but it cannot stay the code of the project.
CREATE FUNCTION app.hand_over_project_codes() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held text;
BEGIN
  FOR held IN SELECT c.code FROM app.project_code c WHERE c.project_id = NEW.id ORDER BY c.code LOOP
    BEGIN
      UPDATE app.project_code c SET area_id = NULL WHERE c.project_id = NEW.id AND c.code = held;
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;
  UPDATE app.project p SET code = app.claim_project_code(p.id, p.workspace_id, NULL, p.name)
   WHERE p.id = NEW.id AND NOT EXISTS (
     SELECT 1 FROM app.project_code c WHERE c.project_id = p.id AND c.code = p.code AND c.area_id IS NULL);
  RETURN NULL;
END;
$$;
CREATE TRIGGER place_project_codes AFTER UPDATE OF area_id ON app.place
  FOR EACH ROW WHEN (NEW.kind = 'project' AND OLD.area_id IS NOT NULL AND NEW.area_id IS NULL)
  EXECUTE FUNCTION app.hand_over_project_codes();

REVOKE EXECUTE ON FUNCTION app.project_code_base(text), app.claim_project_code(uuid, uuid, uuid, text),
  app.give_project_code(), app.task_number_sequence(uuid), app.add_task_number_sequence(uuid), app.count_project_tasks(),
  app.number_tasks(), app.hand_over_project_codes() FROM PUBLIC;

-- The projects there are, the oldest first. Without the triggers, because this is no change of anybody.
ALTER TABLE app.project DISABLE TRIGGER USER;
DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT x.id, x.workspace_id, x.name, pl.area_id FROM app.project x JOIN app.place pl ON pl.id = x.id
     ORDER BY x.created_at, x.id
  LOOP
    UPDATE app.project x SET code = app.claim_project_code(p.id, p.workspace_id, p.area_id, p.name) WHERE x.id = p.id;
    PERFORM app.add_task_number_sequence(p.id);
  END LOOP;
END;
$$;
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE app.project ENABLE TRIGGER USER;
ALTER TABLE app.project
  ALTER COLUMN code SET NOT NULL,
  -- Deferred, because a workspace that is deleted may take the area and its codes first.
  ADD CONSTRAINT project_code_fkey FOREIGN KEY (id, code) REFERENCES app.project_code (project_id, code)
    DEFERRABLE INITIALLY DEFERRED;

DROP TRIGGER project_audit_setting ON app.project;
CREATE TRIGGER project_audit_setting
  AFTER UPDATE OF name, archived_at, history_access, sharing, code, hides_short_ids ON app.project
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();
