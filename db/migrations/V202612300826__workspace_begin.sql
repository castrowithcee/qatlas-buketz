-- What a new workspace begins with: a set of the templates that come with the app, chosen by whoever creates it or
-- by an owner while there is nothing in it. The worker makes all of them in one transaction, which also ends the
-- order, so that a second attempt or a second click makes nothing twice.
CREATE TABLE app.workspace_begin (
  workspace_id uuid NOT NULL PRIMARY KEY REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Null when an owner has closed the choice without one.
  template_set text CHECK (template_set IN ('private', 'team', 'company')),
  status       text NOT NULL CHECK (status IN ('pending', 'done', 'failed', 'closed')),
  -- Why it failed.
  reason       text CHECK (reason IN ('templates_off', 'internal')),
  -- Of the last order. The job of an earlier one does nothing any more.
  order_id     uuid NOT NULL DEFAULT gen_random_uuid(),
  CHECK (status = 'closed' OR template_set IS NOT NULL),
  CHECK ((status = 'failed') = (reason IS NOT NULL))
);

-- Only for owners in person. An instance admin who has created the workspace learns nothing of what became of it.
-- Changes go through the functions below.
REVOKE INSERT, UPDATE, DELETE ON app.workspace_begin FROM buketz_app;
ALTER TABLE app.workspace_begin ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspace_begin_select ON app.workspace_begin FOR SELECT
  USING (app.acting_token() IS NULL AND app.has_workspace_permission(workspace_id, 'places.manage'));

-- Whether it has no project, teamspace or base. Personal areas, what is in them and the trash do not count, and a
-- board is always in one of these.
CREATE FUNCTION app.workspace_is_empty(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_workspace_member(ws) AND NOT EXISTS (
    SELECT 1 FROM app.place p
     WHERE p.workspace_id = ws AND p.kind <> 'personal' AND p.area_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM app.trashed_place t WHERE t.place_id = p.id))
$$;

-- The id for the job, which the caller adds in the same transaction. Null when another order waits already or the
-- workspace is not empty any more.
CREATE FUNCTION app.order_workspace_begin(ws uuid, chosen text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Whoever creates the workspace chooses for its first owner, but only while doing so.
  is_new CONSTANT boolean := EXISTS (
    SELECT 1 FROM app.workspace w WHERE w.id = ws AND w.xmin = pg_current_xact_id()::xid);
  its    uuid;
BEGIN
  IF app.acting_token() IS NOT NULL OR NOT (is_new OR app.has_workspace_permission(ws, 'places.manage')) THEN
    RAISE EXCEPTION 'only an owner chooses what the workspace begins with' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Behind the transaction that may be making an earlier order right now, whose places only the next statement sees.
  PERFORM 1 FROM app.workspace_begin b WHERE b.workspace_id = ws FOR UPDATE;
  IF NOT is_new AND NOT app.workspace_is_empty(ws) THEN
    RETURN NULL;
  END IF;
  INSERT INTO app.workspace_begin AS b (workspace_id, template_set, status) VALUES (ws, chosen, 'pending')
    ON CONFLICT (workspace_id) DO UPDATE
      SET template_set = excluded.template_set, status = 'pending', reason = NULL, order_id = excluded.order_id
      WHERE b.status <> 'pending'
    RETURNING order_id INTO its;
  RETURN its;
END;
$$;

-- For all owners. What waits stays.
CREATE FUNCTION app.close_workspace_begin(ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL OR NOT app.has_workspace_permission(ws, 'places.manage') THEN
    RAISE EXCEPTION 'only an owner chooses what the workspace begins with' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.workspace_begin AS b (workspace_id, status) VALUES (ws, 'closed')
    ON CONFLICT (workspace_id) DO UPDATE SET status = 'closed', reason = NULL WHERE b.status <> 'pending';
END;
$$;

-- First in the transaction that makes the places, as the owner they are made for. Whoever gets true makes them, and
-- another attempt waits here for the end of the transaction. False also when the account is no owner any more.
CREATE FUNCTION app.finish_workspace_begin(ws uuid, its uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.workspace_begin b SET status = 'done'
   WHERE b.workspace_id = ws AND b.order_id = its AND b.status = 'pending'
     AND app.acting_token() IS NULL AND app.has_workspace_permission(ws, 'places.manage');
  RETURN FOUND;
END;
$$;

-- Nothing for an order that has ended.
CREATE FUNCTION app.fail_workspace_begin(its uuid, why text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  UPDATE app.workspace_begin b SET status = 'failed', reason = why WHERE b.order_id = its AND b.status = 'pending';
END;
$$;

-- Ends what no job works on any more, because the worker stopped in its last attempt.
CREATE FUNCTION app.clean_workspace_begins() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  UPDATE app.workspace_begin b SET status = 'failed', reason = 'internal'
   WHERE b.status = 'pending'
     AND NOT EXISTS (SELECT 1 FROM app.job j
                      WHERE j.type = 'workspaces.begin' AND j.status IN ('queued', 'running')
                        AND j.payload ->> 'orderId' = b.order_id::text);
END;
$$;
