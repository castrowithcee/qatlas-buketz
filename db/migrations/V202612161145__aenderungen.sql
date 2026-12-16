-- The changes of a workspace in a gapless sequence, for clients that follow them with a cursor.
-- An entry is a hint without content: what changed, how, and the version it has now.
--
-- The number comes from the workspace's row in app.change_head. Its lock is held until commit, so
-- numbers become visible in their order, a rollback leaves no gap, and whoever has read up to n
-- has missed nothing below n. Because writers queue on that lock, an operation records its change
-- last: whoever holds it must not wait for another lock.

CREATE TABLE app.change_head (
  workspace_id    uuid   NOT NULL PRIMARY KEY REFERENCES app.workspace (id) ON DELETE CASCADE,
  last_seq        bigint NOT NULL,
  -- Entries up to here are deleted. A cursor below it has a gap.
  removed_through bigint NOT NULL DEFAULT 0
);

CREATE TABLE app.change (
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  seq          bigint      NOT NULL,
  -- No foreign keys on purpose: an entry outlives what it names.
  project_id   uuid,
  object_type  text        NOT NULL CHECK (object_type <> ''),
  object_id    uuid        NOT NULL,
  kind         text        NOT NULL CHECK (kind IN ('upsert', 'delete', 'access_lost', 'access_gained')),
  version      integer,
  -- The only account an access entry is for.
  account_id   uuid,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, seq),
  CHECK ((kind IN ('access_lost', 'access_gained')) = (account_id IS NOT NULL))
);
CREATE INDEX change_created_at_idx ON app.change (created_at);

ALTER TABLE app.change_head ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.change ENABLE ROW LEVEL SECURITY;

-- Read only for the runtime role: entries arise through the functions below.
CREATE POLICY change_head_select ON app.change_head FOR SELECT
  USING (app.is_workspace_member(workspace_id));
-- A lost access stays visible to its account, which by then passes no membership check. Everything
-- else follows the current rights: the project's, or without a project those in the workspace.
CREATE POLICY change_select ON app.change FOR SELECT
  USING (
    CASE
      WHEN kind = 'access_lost' THEN
        account_id = app.acting_account()
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> app.acting_account() THEN false
      WHEN project_id IS NOT NULL THEN app.has_project_permission(project_id, 'project.view')
      WHEN object_type = 'workspace_member' AND object_id <> app.acting_account() THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      ELSE app.is_workspace_member(workspace_id)
    END
  );

-- Internal, not callable by the runtime role.
CREATE FUNCTION app.append_change(
  ws uuid, project uuid, type text, object uuid, change_kind text, object_version integer, account uuid
) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH head AS (
    INSERT INTO app.change_head AS h (workspace_id, last_seq) VALUES (ws, 1)
    ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq + 1
    RETURNING last_seq
  )
  INSERT INTO app.change (workspace_id, seq, project_id, object_type, object_id, kind, version, account_id)
  SELECT ws, last_seq, project, type, object, change_kind, object_version, account FROM head
$$;
REVOKE EXECUTE ON FUNCTION app.append_change(uuid, uuid, text, uuid, text, integer, uuid) FROM PUBLIC;

-- For the domain operations, through recordChange in src/lib/sync.
CREATE FUNCTION app.record_change(
  ws uuid, project uuid, type text, object uuid, change_kind text, object_version integer
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_workspace_member(ws) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM app.project p WHERE p.id = record_change.project AND p.workspace_id <> ws) THEN
    RAISE EXCEPTION 'the project belongs to another workspace' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(ws, project, type, object, change_kind, object_version, NULL);
END;
$$;

-- Memberships also begin and end without an operation that could record it: accepting an invitation
-- has no acting account, and leaving a workspace ends its project memberships by cascade, which
-- whoever manages the workspace cannot even see. Hence triggers, for every way.
CREATE FUNCTION app.record_membership_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  ws uuid := m ->> 'workspace_id';
  account uuid := m ->> 'user_id';
  project uuid := m ->> 'project_id';
  scope text := CASE WHEN project IS NULL THEN 'workspace' ELSE 'project' END;
BEGIN
  -- The workspace itself is being deleted.
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = ws) THEN
    RETURN NULL;
  END IF;
  PERFORM app.append_change(ws, project, TG_TABLE_NAME, account,
    CASE WHEN TG_OP = 'DELETE' THEN 'delete' ELSE 'upsert' END, NULL, NULL);
  IF TG_OP <> 'UPDATE' THEN
    PERFORM app.append_change(ws, project, scope, COALESCE(project, ws),
      CASE WHEN TG_OP = 'DELETE' THEN 'access_lost' ELSE 'access_gained' END, NULL, account);
  END IF;
  RETURN NULL;
END;
$$;

-- Triggers of one event run in name order. These must sort after the foreign key triggers
-- (RI_...), so that the cascade has locked its rows before the head is locked.
CREATE TRIGGER workspace_member_change
  AFTER INSERT OR DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.record_membership_change();
CREATE TRIGGER workspace_member_role_change
  AFTER UPDATE ON app.workspace_member
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.record_membership_change();
CREATE TRIGGER project_member_change
  AFTER INSERT OR DELETE ON app.project_member
  FOR EACH ROW EXECUTE FUNCTION app.record_membership_change();
CREATE TRIGGER project_member_role_change
  AFTER UPDATE ON app.project_member
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.record_membership_change();

-- Cleanup by the worker, which acts for no account. Definer: removes entries older than 30 days,
-- always from the start of the sequence, and returns nothing but their number.
CREATE FUNCTION app.delete_expired_changes() RETURNS bigint
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH expired AS (
    SELECT workspace_id, max(seq) AS through
      FROM app.change
     WHERE created_at < now() - interval '30 days'
     GROUP BY workspace_id
  ), marked AS (
    UPDATE app.change_head h SET removed_through = e.through
      FROM expired e
     WHERE h.workspace_id = e.workspace_id
    RETURNING h.workspace_id, h.removed_through
  ), gone AS (
    DELETE FROM app.change c USING marked m
     WHERE c.workspace_id = m.workspace_id AND c.seq <= m.removed_through
    RETURNING 1
  )
  SELECT count(*) FROM gone
$$;
