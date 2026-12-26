-- Access to a single app for accounts and groups of its workspace, without a role in its base. Nobody with one is
-- somebody of the base: app.place_roles and all that rests on it know nothing of these, and no policy opens anything
-- of the base for them. What they see of an app, they get from app.open_app alone.

CREATE TABLE app.base_app_access (
  -- What visibleTo in the document of an app names.
  id            uuid        NOT NULL PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  base_id       uuid        NOT NULL,
  app_id        uuid        NOT NULL,
  -- Whom it is for: one of the three. An invitation becomes the account when it is accepted.
  user_id       uuid,
  group_id      uuid,
  invitation_id uuid        REFERENCES app.invitation (id) ON DELETE CASCADE,
  level         text        NOT NULL CHECK (level IN ('view', 'edit')),
  version       integer     NOT NULL DEFAULT 1,
  created_by    uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT base_app_access_holder_check CHECK (num_nonnulls(user_id, group_id, invitation_id) = 1),
  FOREIGN KEY (app_id, base_id, workspace_id) REFERENCES app.base_app (id, base_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (group_id, workspace_id) REFERENCES app.account_group (id, workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX base_app_access_user_idx ON app.base_app_access (app_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX base_app_access_group_idx ON app.base_app_access (app_id, group_id) WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX base_app_access_invitation_idx ON app.base_app_access (app_id, invitation_id)
  WHERE invitation_id IS NOT NULL;
CREATE INDEX base_app_access_app_id_idx ON app.base_app_access (app_id);
CREATE INDEX base_app_access_base_id_idx ON app.base_app_access (base_id);
CREATE INDEX base_app_access_account_idx ON app.base_app_access (user_id, workspace_id) WHERE user_id IS NOT NULL;
CREATE INDEX base_app_access_group_id_idx ON app.base_app_access (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX base_app_access_invitation_id_idx ON app.base_app_access (invitation_id) WHERE invitation_id IS NOT NULL;
CREATE INDEX base_app_access_created_by_idx ON app.base_app_access (created_by);

-- What identifies a row never changes.
REVOKE UPDATE ON app.base_app_access FROM buketz_app;
GRANT UPDATE (level) ON app.base_app_access TO buketz_app;

CREATE FUNCTION app.check_base_app_access() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area CONSTANT uuid := app.private_area(NEW.base_id);
BEGIN
  IF app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'a token gives no access'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_app_access_token';
  END IF;
  IF area IS NOT NULL THEN
    IF NEW.group_id IS NOT NULL THEN
      RAISE EXCEPTION 'an app of a personal area is for single people'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'base_app_access_group';
    END IF;
    -- Not for an invitation that is accepted, which changes nothing but whom it is for.
    IF (TG_OP = 'INSERT' OR NEW.level <> OLD.level) AND app.acting_account() IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = area AND pe.owner_id = app.acting_account()) THEN
      RAISE EXCEPTION 'only the owner of the personal area gives access'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_app_access_owner';
    END IF;
  END IF;
  -- Waits for whoever accepts it at the same time and then finds it accepted.
  IF TG_OP = 'INSERT' AND NEW.invitation_id IS NOT NULL THEN
    PERFORM 1 FROM app.invitation i
      WHERE i.id = NEW.invitation_id AND i.workspace_id = NEW.workspace_id AND i.accepted_at IS NULL
        FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not an open invitation of the workspace'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'base_app_access_invitation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER base_app_access_check BEFORE INSERT OR UPDATE ON app.base_app_access
  FOR EACH ROW EXECUTE FUNCTION app.check_base_app_access();
CREATE TRIGGER base_app_access_version BEFORE UPDATE ON app.base_app_access
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- Only for whoever manages the base, and for a person. Those who have access learn of it through app.app_access
-- alone. In an archived base it can still be taken away.
ALTER TABLE app.base_app_access ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_app_access_select ON app.base_app_access FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL AND base_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY base_app_access_insert ON app.base_app_access FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND created_by = app.acting_account() AND app.may_build_apps(base_id)
              AND EXISTS (SELECT 1 FROM app.base_app a WHERE a.id = base_app_access.app_id AND a.deleted_at IS NULL));
-- USING also decides who may lock a row.
CREATE POLICY base_app_access_update ON app.base_app_access FOR UPDATE
  USING (app.acting_token() IS NULL AND app.has_place_permission(base_id, 'project.manage'))
  WITH CHECK (app.acting_token() IS NULL AND app.may_build_apps(base_id));
CREATE POLICY base_app_access_delete ON app.base_app_access FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(base_id, 'project.manage'));

-- Which of the ids are grants of the app, for whoever builds it. Also for a token, which knows them from the document.
CREATE FUNCTION app.known_app_grants(of_app uuid, ids uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id FROM app.base_app_access g
   WHERE g.app_id = of_app AND g.id = ANY (ids) AND app.has_place_permission(g.base_id, 'project.manage')
$$;

-- What the acting account may do with an app, no row when there is none for it. Everything that reads or changes
-- through an app starts from this: it alone knows how somebody comes to an app. Access rests while the app or its base
-- is in the trash and while nothing is published. Whoever only sees the base is here without grants, and so may read
-- what has no visibleTo. Changing always takes a grant, also from those who manage the base. Internal.
CREATE FUNCTION app.app_access(of_app uuid) RETURNS TABLE (
  app_id uuid, workspace_id uuid, base_id uuid, account_id uuid,
  -- view or edit, of several grants the strongest.
  level text, grants uuid[], manages boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.workspace_id, a.base_id, app.acting_account(),
         -- An archived base and the area of an owner who may not use one right now leave only reading.
         CASE WHEN g.edits AND b.archived_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM app.api_token t WHERE t.id = app.acting_token() AND t.read_only)
                AND NOT EXISTS (
                  SELECT 1 FROM app.personal pe
                   WHERE pe.id = app.private_area(a.base_id) AND NOT EXISTS (
                     SELECT 1 FROM app.workspace_member wm
                      WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id
                        AND app.role_has_permission(wm.role_id, 'personal.use')))
              THEN 'edit' ELSE 'view' END,
         COALESCE(g.ids, '{}'), app.has_place_permission(a.base_id, 'project.manage')
    FROM app.base_app a JOIN app.base b ON b.id = a.base_id
   CROSS JOIN LATERAL (
     SELECT array_agg(x.id ORDER BY x.id) AS ids, bool_or(x.level = 'edit') AS edits
       FROM app.base_app_access x
      WHERE x.app_id = a.id
        AND (x.user_id = app.acting_account() OR x.group_id IN (
          SELECT gm.group_id FROM app.account_group_member gm WHERE gm.user_id = app.acting_account()))
        -- A token restricted to places reaches no app this way, as in app.shared_pages.
        AND (app.acting_token() IS NULL OR EXISTS (
          SELECT 1 FROM app.api_token t
           WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
             AND t.revoked_at IS NULL AND NOT t.excludes_personal
             AND (t.workspace_ids IS NULL OR a.workspace_id = ANY (t.workspace_ids))))) g
   WHERE a.id = of_app AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
     AND (g.ids IS NOT NULL OR app.has_place_permission(a.base_id, 'project.view'))
$$;
REVOKE EXECUTE ON FUNCTION app.app_access(uuid) FROM PUBLIC;

-- As before, and whoever fills a group with access to an app manages the base of that app: it gives no access to a
-- place, so the roles tell nothing of it. Also while the app or its base is in the trash, both may come back.
CREATE OR REPLACE FUNCTION app.may_fill_group(g uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.place_group pg
                      WHERE pg.group_id = g AND NOT app.may_give_place_role(pg.place_id, pg.role_id))
     AND NOT EXISTS (SELECT 1 FROM app.base_app_access a
                      WHERE a.group_id = g AND NOT app.may_give_place_permission(a.base_id, 'project.manage'))
$$;

-- ------------------------------------------------------------------------------------- how it ends

-- An app of a personal area that goes to the team has other managers from then on, who decide anew. In the other
-- direction no group may stay.
CREATE FUNCTION app.end_app_access_with_area() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.base_app_access WHERE base_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER place_app_access_ended AFTER UPDATE OF area_id ON app.place
  FOR EACH ROW WHEN (NEW.kind = 'base' AND OLD.area_id IS DISTINCT FROM NEW.area_id)
  EXECUTE FUNCTION app.end_app_access_with_area();

-- As before, and the memberships of those with access to an app of the bases: whoever ends one holds it and waits for
-- the access later.
CREATE OR REPLACE FUNCTION app.lock_base_handover(bases uuid[], managers uuid[], new_group uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  own CONSTANT uuid[] := ARRAY(SELECT b.id FROM unnest(bases) AS b (id) WHERE app.may_hand_over(b.id) ORDER BY b.id);
  ws CONSTANT uuid := (SELECT pl.workspace_id FROM app.place pl WHERE pl.id = own[1]);
BEGIN
  IF ws IS NULL THEN
    RETURN;
  END IF;
  IF new_group IS NOT NULL THEN
    PERFORM app.lock_group(new_group);
  END IF;
  PERFORM app.lock_place_members(b.id) FROM (SELECT unnest(own) AS id) b;
  -- FOR SHARE: the role in the workspace decides who may take a base over.
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = ws AND (wm.user_id = ANY (managers)
       OR wm.user_id IN (SELECT s.user_id FROM app.base_app_access s WHERE s.base_id = ANY (own)))
    ORDER BY wm.user_id FOR SHARE;
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (managers) ORDER BY u.id FOR SHARE;
  PERFORM pg_advisory_xact_lock(hashtextextended('base_formula ' || ws, 0));
  PERFORM 1 FROM app.base b WHERE b.id = ANY (own) ORDER BY b.id FOR UPDATE;
END;
$$;

-- As before, and the access to apps over the bases in the area.
CREATE OR REPLACE FUNCTION app.close_area(area uuid, member uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account uuid;
BEGIN
  FOR account IN
    SELECT member
    UNION
    SELECT pm.user_id FROM app.place pl JOIN app.place_member pm ON pm.place_id = pl.id
     WHERE pl.id = area OR pl.area_id = area
     ORDER BY 1
  LOOP
    PERFORM app.lock_assignee(account);
  END LOOP;
  DELETE FROM app.page_share s USING app.place pl
   WHERE pl.id = s.place_id AND (pl.id = area OR pl.area_id = area);
  DELETE FROM app.base_app_access s USING app.place pl
   WHERE pl.id = s.base_id AND pl.area_id = area;
END;
$$;

-- As before. An invitation may wait for shares of pages and for access to apps.
CREATE OR REPLACE FUNCTION app.end_share_invitation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.invitation i WHERE i.id IN (
    SELECT o.id FROM app.invitation o
     WHERE o.id = OLD.invitation_id AND o.only_shares AND o.accepted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM app.page_share s WHERE s.invitation_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM app.base_app_access s WHERE s.invitation_id = o.id)
       FOR UPDATE OF o SKIP LOCKED);
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_app_access_invitation_ended AFTER DELETE ON app.base_app_access
  FOR EACH ROW WHEN (OLD.invitation_id IS NOT NULL) EXECUTE FUNCTION app.end_share_invitation();

-- As before, and the access that waits for the invitations becomes that of the account.
CREATE OR REPLACE FUNCTION app.accept_open_workspace_invitations(p_accepted uuid, p_user uuid)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  address text;
  invitations uuid[];
  workspaces uuid[];
BEGIN
  SELECT i.email INTO address
  FROM app.invitation i
  JOIN app.auth_user u ON u.id = p_user AND u.email = i.email
  WHERE i.id = p_accepted AND i.accepted_at = now();
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Fixed here once: an invitation issued meanwhile must not add a workspace that is not locked.
  invitations := ARRAY(
    SELECT o.id
    FROM app.invitation o
    WHERE o.workspace_id IS NOT NULL
      AND (o.id = p_accepted
           OR (o.email = address AND o.accepted_at IS NULL AND o.expires_at > now()))
    ORDER BY o.id
    FOR UPDATE
  );
  workspaces := ARRAY(
    SELECT DISTINCT o.workspace_id FROM app.invitation o WHERE o.id = ANY (invitations)
  );

  -- Who holds one of them, to end it with its page or app, waits for the head later.
  PERFORM 1 FROM app.page_share s WHERE s.invitation_id = ANY (invitations) ORDER BY s.id FOR UPDATE;
  PERFORM 1 FROM app.base_app_access s WHERE s.invitation_id = ANY (invitations) ORDER BY s.id FOR UPDATE;
  -- What the foreign keys of the memberships would lock later: whoever holds a head must not wait
  -- for another lock.
  PERFORM 1 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id FOR KEY SHARE;
  -- An upsert, so that a workspace without a head yet is locked as well. It consumes no number.
  INSERT INTO app.change_head AS h (workspace_id, last_seq)
  SELECT w.id, 0 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id
  ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq;

  INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT o.workspace_id, p_user, o.role_id
  FROM app.invitation o
  WHERE o.id = ANY (invitations)
  ON CONFLICT (workspace_id, user_id) DO NOTHING;
  -- Whoever was a member already may have a share of the page or access to the app.
  DELETE FROM app.page_share s
   WHERE s.invitation_id = ANY (invitations)
     AND EXISTS (SELECT 1 FROM app.page_share o WHERE o.page_id = s.page_id AND o.user_id = p_user);
  UPDATE app.page_share s SET user_id = p_user, invitation_id = NULL WHERE s.invitation_id = ANY (invitations);
  DELETE FROM app.base_app_access s
   WHERE s.invitation_id = ANY (invitations)
     AND EXISTS (SELECT 1 FROM app.base_app_access o WHERE o.app_id = s.app_id AND o.user_id = p_user);
  UPDATE app.base_app_access s SET user_id = p_user, invitation_id = NULL WHERE s.invitation_id = ANY (invitations);
  UPDATE app.invitation SET accepted_at = now()
  WHERE id = ANY (invitations) AND accepted_at IS NULL;
  RETURN cardinality(invitations);
END;
$$;
