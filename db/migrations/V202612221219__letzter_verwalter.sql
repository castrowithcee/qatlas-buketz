-- The last manager of a place stays. A membership with project.manage ends or loses that right only
-- while another one in the place keeps it, on every way: the statement itself, the end of the
-- workspace membership and the deletion of the account. Deleting the place or the workspace passes,
-- their row is gone by then.

-- The lock of lockProject in src/lib/projects/members.ts, so that the count below follows every
-- other change of the same place.
CREATE FUNCTION app.lock_place_members(p uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('project-members:' || p, 0)) $$;
REVOKE EXECUTE ON FUNCTION app.lock_place_members(uuid) FROM PUBLIC;

-- All places the account manages (in one workspace, or in all with ws null), in a fixed order, so
-- that two cascades over several places cannot deadlock.
CREATE FUNCTION app.lock_managed_places(account uuid, ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  p uuid;
BEGIN
  FOR p IN
    SELECT pm.place_id FROM app.place_member pm
     WHERE pm.user_id = account AND (ws IS NULL OR pm.workspace_id = ws)
       AND app.role_has_permission(pm.role_id, 'project.manage')
     ORDER BY pm.place_id
  LOOP
    PERFORM app.lock_place_members(p);
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.lock_managed_places(uuid, uuid) FROM PUBLIC;

-- Locks before the change and counts after the statement, with a snapshot taken then.
CREATE FUNCTION app.keep_place_manager() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.role_has_permission(OLD.role_id, 'project.manage')
     AND EXISTS (SELECT 1 FROM app.place WHERE id = OLD.place_id)
     AND EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    IF TG_WHEN = 'BEFORE' THEN
      PERFORM app.lock_place_members(OLD.place_id);
    ELSIF NOT EXISTS (
      SELECT 1 FROM app.place_member pm
       WHERE pm.place_id = OLD.place_id AND app.role_has_permission(pm.role_id, 'project.manage')
    ) THEN
      RAISE EXCEPTION 'the last manager of a place stays'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'place_keeps_manager';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
-- The names sort first: the lock of the place is taken before the other triggers lock anything.
CREATE TRIGGER place_member_0_manager_lock BEFORE UPDATE OR DELETE ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.keep_place_manager();
CREATE TRIGGER place_member_0_manager_check AFTER UPDATE OR DELETE ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.keep_place_manager();

-- The cascades from a workspace membership or an account reach the places one by one in no fixed
-- order and lock rows first, hence all their locks are taken before them.
CREATE FUNCTION app.lock_places_of_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'auth_user' THEN
    PERFORM app.lock_managed_places(OLD.id, NULL);
  ELSIF EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    PERFORM app.lock_managed_places(OLD.user_id, OLD.workspace_id);
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER workspace_member_0_place_locks BEFORE DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.lock_places_of_member();
CREATE TRIGGER auth_user_0_place_locks BEFORE DELETE ON app.auth_user
  FOR EACH ROW EXECUTE FUNCTION app.lock_places_of_member();
