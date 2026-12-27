-- What the audit log hears of API tokens, see app.write_audit: created with their scope, revoked, and ended by a new
-- password or because the account was locked.
--
-- A token belongs to an account and may reach several workspaces. Each of them gets a line of its own with what the token
-- reaches there. Nothing in it may tell that the token reaches more: another workspace, or a personal area. So a token
-- without a restriction looks like one for this workspace, and one that reaches only personal areas in it leaves no
-- trace.
--
-- What ends or changes a token as a consequence is left out: the account or a workspace is deleted, a membership ends.

-- The workspaces that the token reaches now, with the single places if it is restricted to some.
CREATE FUNCTION app.audit_token_reach(t app.api_token, OUT workspace_id uuid, OUT places uuid[]) RETURNS SETOF record
  LANGUAGE sql STABLE
AS $$
  SELECT m.workspace_id, CASE WHEN w.is_whole IS NOT TRUE THEN s.places END
    FROM app.workspace_member m
   CROSS JOIN LATERAL (SELECT t.workspace_ids IS NULL OR m.workspace_id = ANY (t.workspace_ids) AS is_whole) w
   CROSS JOIN LATERAL (
     SELECT ARRAY(SELECT pl.id FROM app.place pl
                   WHERE pl.id = ANY (t.project_ids) AND pl.workspace_id = m.workspace_id
                     AND NOT app.is_private_place(pl.id)
                   ORDER BY pl.id) AS places) s
   WHERE m.user_id = t.user_id
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
     AND (w.is_whole OR cardinality(s.places) > 0)
$$;

CREATE FUNCTION app.audit_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Only app.follow_password revokes from a trigger. app.lock_account locks the account first.
  cause   CONSTANT text := CASE
    WHEN TG_OP = 'INSERT' THEN NULL
    WHEN pg_trigger_depth() > 1 THEN 'password'
    WHEN EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = NEW.user_id AND u.locked_at IS NOT NULL) THEN 'locked' END;
  -- Whoever sets a new password for themselves acts for no account yet.
  is_self CONSTANT boolean := cause = 'password' AND app.acting_account() IS NULL;
  reached record;
  scope   jsonb;
BEGIN
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', NEW.user_id::text, true);
  ELSIF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  FOR reached IN SELECT * FROM app.audit_token_reach(NEW) LOOP
    scope := jsonb_build_object('readOnly', NEW.read_only, 'places', to_jsonb(reached.places));
    PERFORM app.write_audit('tokens', 'token', false, NULL,
      ARRAY[ROW(reached.workspace_id, NULL, NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object],
      CASE WHEN TG_OP = 'UPDATE' THEN scope END,
      CASE WHEN TG_OP = 'INSERT' THEN scope WHEN cause IS NOT NULL THEN jsonb_build_object('cause', cause) END,
      NULL, app.audit_holder(NEW.user_id, NULL, NULL));
    -- It is something of the workspace itself. In other_place_ids search and filter by place find it.
    UPDATE app.audit_item i SET other_place_ids = reached.places
     WHERE i.entry_id = currval('app.audit_entry_id_seq') AND reached.places IS NOT NULL;
  END LOOP;
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', '', true);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_audit AFTER INSERT ON app.api_token
  FOR EACH ROW EXECUTE FUNCTION app.audit_token();
-- The end of an account also takes the secret.
CREATE TRIGGER api_token_audit_revoked AFTER UPDATE OF revoked_at ON app.api_token
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND OLD.token_hash = NEW.token_hash)
  EXECUTE FUNCTION app.audit_token();

-- As every other copy of the name, which goes with its account.
CREATE FUNCTION app.rename_audit_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.audit_item SET title = NEW.name WHERE title_id = NEW.id AND NOT is_gone;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_audit_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION app.rename_audit_token();

-- As before, and with the places of a scope. Those that the reader does not see are one hidden entry, without their
-- number. An owner is only told of it when nothing else is left: for an owner a hidden place is a personal one.
CREATE OR REPLACE FUNCTION app.audit_state(state jsonb, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
DECLARE
  named uuid;
  ids   uuid[];
  seen  integer;
BEGIN
  IF state ->> 'parent' IS NOT NULL THEN
    named := (state ->> 'parent')::uuid;
    RETURN jsonb_set(state, '{parent}', COALESCE(
      (SELECT jsonb_build_object('id', p.id, 'title', p.title) FROM app.page p
        WHERE p.id = named AND app.audit_shows(is_owner, places, p.place_id, NULL, false)),
      '{"id": null, "title": null}'));
  ELSIF state ->> 'folder' IS NOT NULL THEN
    named := (state ->> 'folder')::uuid;
    RETURN jsonb_set(state, '{folder}', COALESCE(
      (SELECT jsonb_build_object('id', d.id, 'title', d.name) FROM app.file_folder d
        WHERE d.id = named AND app.audit_shows(is_owner, places, d.place_id, NULL, false)),
      '{"id": null, "title": null}'));
  ELSIF state ->> 'base' IS NOT NULL THEN
    named := (state ->> 'base')::uuid;
    RETURN jsonb_set(state, '{base}', app.audit_place(named, app.audit_shows(is_owner, places, named, NULL, false)));
  ELSIF state ->> 'places' IS NOT NULL THEN
    ids := ARRAY(SELECT p.id::uuid FROM jsonb_array_elements_text(state -> 'places') p (id));
    seen := (SELECT count(*) FROM unnest(ids) p (id) WHERE app.audit_shows(is_owner, places, p.id, NULL, false));
    RETURN jsonb_set(state, '{places}', app.audit_side(ids, is_owner, places)
      || CASE WHEN NOT is_owner AND seen > 0 AND seen < cardinality(ids)
              THEN jsonb_build_array(app.audit_place(ids[1], false)) ELSE '[]' END);
  END IF;
  RETURN state;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.audit_token_reach(app.api_token), app.audit_token(), app.rename_audit_token() FROM PUBLIC;
