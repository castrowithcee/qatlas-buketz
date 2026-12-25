-- An address of its own for every app, /a/<name>, for whoever uses it. The name is chosen by whoever manages the base.
-- Without one its id stands in the same place, so no app has to be given a name.

-- Every name that an app has or had. It stays with the app as long as that exists, also in the trash, and leads to it.
-- One table for all, because two apps of different workspaces must not have the same.
CREATE TABLE app.base_app_address (
  address      text        NOT NULL PRIMARY KEY
               CHECK (address ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(address) BETWEEN 2 AND 50
                      -- Never what could be the id of an app.
                      AND replace(address, '-', '') !~ '^[0-9a-f]{32}$'),
  app_id       uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (address, app_id),
  FOREIGN KEY (app_id, base_id, workspace_id) REFERENCES app.base_app (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_app_address_app_id_idx ON app.base_app_address (app_id);

-- Which names are taken, and by whom, is for nobody to read. The functions below answer for one of them.
ALTER TABLE app.base_app_address ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.base_app_address FROM buketz_app;

ALTER TABLE app.base_app
  -- The name that counts now, null while there is none.
  ADD COLUMN address text,
  -- Whether the sign-in at this address shows name, icon and color to everybody who opens it.
  ADD COLUMN shows_at_sign_in boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT base_app_address_fkey FOREIGN KEY (address, id) REFERENCES app.base_app_address (address, app_id);
GRANT UPDATE (address, shows_at_sign_in) ON app.base_app TO buketz_app;

DROP TRIGGER base_app_changed ON app.base_app;
CREATE TRIGGER base_app_changed BEFORE UPDATE ON app.base_app
  FOR EACH ROW WHEN (
    (OLD.name, OLD.description, OLD.icon, OLD.color, OLD.position, OLD.deleted_at, OLD.address, OLD.shows_at_sign_in)
    IS DISTINCT FROM
    (NEW.name, NEW.description, NEW.icon, NEW.color, NEW.position, NEW.deleted_at, NEW.address, NEW.shows_at_sign_in))
  EXECUTE FUNCTION app.stamp_base_app();

-- Keeps the name for the app, for whoever may build it. False when another app has it, also one that is given it at
-- the same time.
CREATE FUNCTION app.hold_app_address(of_app uuid, wanted text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.base_app_address (address, app_id, workspace_id, base_id)
    SELECT wanted, a.id, a.workspace_id, a.base_id FROM app.base_app a
     WHERE a.id = of_app AND a.deleted_at IS NULL AND app.may_build_apps(a.base_id)
  ON CONFLICT (address) DO NOTHING;
  -- A statement of its own, which sees what the one before has waited for.
  RETURN EXISTS (SELECT 1 FROM app.base_app_address h
                   JOIN app.base_app a ON a.id = h.app_id
                  WHERE h.address = wanted AND h.app_id = of_app AND app.may_build_apps(a.base_id));
END;
$$;

-- The app that an address leads to: a name it has or had, or its id. Internal, because it tells it of every app.
CREATE FUNCTION app.app_at_address(asked text) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN asked ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN asked::uuid
              ELSE (SELECT h.app_id FROM app.base_app_address h WHERE h.address = asked) END
$$;
REVOKE EXECUTE ON FUNCTION app.app_at_address(text) FROM PUBLIC;

-- The app at an address with the address that counts now, for whoever may open it. No row for all others, whatever the
-- reason: also that a name is a former one is only told here.
CREATE FUNCTION app.find_app(asked text) RETURNS TABLE (id uuid, address text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, COALESCE(a.address, a.id::text)
    FROM app.app_access(app.app_at_address(asked)) x JOIN app.base_app a ON a.id = x.app_id
$$;

-- What the sign-in at an address shows to somebody who is not signed in, no row for nothing. It is just as well no row
-- for an address without an app, for an app that is deleted, not published or in a personal area, and for one whose
-- managers do not want it.
CREATE FUNCTION app.app_sign_in(asked text) RETURNS TABLE (name text, icon text, color text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.name, a.icon, a.color FROM app.base_app a
   WHERE a.id = app.app_at_address(asked) AND a.shows_at_sign_in
     AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id) AND NOT app.is_private_place(a.base_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
$$;

-- Where an invitation leads that was issued for access to a single app and nothing else. Only for one that is accepted
-- in this very transaction, before app.accept_open_workspace_invitations hands the access over.
CREATE FUNCTION app.invited_app(accepted uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT min(COALESCE(a.address, a.id::text))
    FROM app.invitation i
    JOIN app.base_app_access g ON g.invitation_id = i.id
    JOIN app.base_app a ON a.id = g.app_id
   WHERE i.id = accepted AND i.accepted_at = now() AND i.only_shares
     AND NOT EXISTS (SELECT 1 FROM app.page_share s WHERE s.invitation_id = i.id)
  HAVING count(*) = 1
     AND bool_and(a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id)
                  AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id))
$$;

-- As before, and the address, which whoever sees the base gets to pass on.
CREATE OR REPLACE VIEW app.published_base_app WITH (security_barrier = true) AS
  SELECT a.id, a.workspace_id, a.base_id, a.name, a.description, a.icon, a.color,
         (row_number() OVER (PARTITION BY a.base_id ORDER BY a.position, a.id))::integer AS position,
         v.shown, v.shown_since, a.address
    FROM app.base_app a
   CROSS JOIN LATERAL (
     SELECT x.shown, x.shown_since FROM app.base_app_version x
      WHERE x.app_id = a.id ORDER BY x.number DESC LIMIT 1) v
   WHERE a.deleted_at IS NULL AND a.base_id IN (SELECT app.places_with_permission('project.view'));
