-- Tells the service that keeps pages open (src/collab) whose access may have ended or become less,
-- so that it asks again. As in app.notify_streams a notification carries only the id of an account
-- or a workspace. It names the account where a change concerns one, and otherwise the workspace.
--
-- Whoever adds a way to lose a right to a page adds its trigger here. The end of a session by time
-- has none, that is what the service asks for by itself.

CREATE FUNCTION app.notify_access() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_access', to_jsonb(OLD) ->> TG_ARGV[0]);
  RETURN NULL;
END;
$$;

-- Locking and deleting an account end its sessions as well.
CREATE TRIGGER auth_session_access AFTER DELETE ON app.auth_session
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('user_id');

CREATE TRIGGER workspace_member_access_ended AFTER DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('user_id');
CREATE TRIGGER workspace_member_access_changed AFTER UPDATE ON app.workspace_member
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.notify_access('user_id');

CREATE TRIGGER place_member_access_ended AFTER DELETE ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('user_id');
CREATE TRIGGER place_member_access_changed AFTER UPDATE ON app.place_member
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.notify_access('user_id');

-- The update makes somebody lead of the group, or ends that.
CREATE TRIGGER account_group_member_access_ended AFTER DELETE ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('user_id');
CREATE TRIGGER account_group_member_access_changed AFTER UPDATE ON app.account_group_member
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.notify_access('user_id');

-- Also when a place gets another responsible group. A group that is deleted ends its roles first.
CREATE TRIGGER place_group_access_ended AFTER DELETE ON app.place_group
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER place_group_access_changed AFTER UPDATE ON app.place_group
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.notify_access('workspace_id');

-- A page that goes with its place or workspace is deleted as well.
CREATE TRIGGER page_access_ended AFTER DELETE ON app.page
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER page_access_moved AFTER UPDATE OF place_id ON app.page
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER page_access_trashed AFTER UPDATE OF deleted_at ON app.page
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.notify_access('workspace_id');

-- What a role allows. The predefined ones count in every workspace. Definer: the runtime role sees
-- only the workspaces of the acting account.
CREATE FUNCTION app.notify_role_access() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_access', w.id::text)
     FROM app.role r JOIN app.workspace w ON r.workspace_id IS NULL OR w.id = r.workspace_id
    WHERE r.id = OLD.role_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER role_permission_access AFTER UPDATE OR DELETE ON app.role_permission
  FOR EACH ROW EXECUTE FUNCTION app.notify_role_access();

-- What the connections to open pages may do now, one row for each, in the order asked. A page in the
-- trash counts as gone. The same answer as from the policies, but for many accounts at once, hence
-- definer. app.account_places is the body of app.account_has_place_permission, which would not be
-- planned together with the rest and takes 25 times as long.
CREATE FUNCTION app.live_access(sessions uuid[], accounts uuid[], pages uuid[])
  RETURNS TABLE (signed_in boolean, workspace_id uuid, may_view boolean, may_edit boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_session s JOIN app.auth_user u ON u.id = s.user_id
                  WHERE s.id = c.session AND s.user_id = c.account AND s.expires_at > now()
                    AND u.locked_at IS NULL),
         p.workspace_id,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.view') a WHERE a.place_id = p.place_id),
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.edit') a WHERE a.place_id = p.place_id)
    FROM unnest(sessions, accounts, pages) WITH ORDINALITY AS c (session, account, page, n)
    LEFT JOIN app.page p ON p.id = c.page AND p.deleted_at IS NULL
   ORDER BY c.n
$$;
