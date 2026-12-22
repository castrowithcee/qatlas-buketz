-- Accepting an invitation creates memberships in several workspaces in one transaction, and each of
-- them locks the workspace's row in app.change_head until commit. Two acceptances into the same
-- workspaces in opposite order therefore deadlocked. This function now creates all of them, the
-- one of the accepted invitation included, and locks every workspace beforehand, ordered by id.
--
-- The guard is unchanged: it acts only for an invitation accepted in the current transaction that
-- carries the address of p_user. The count covers every invitation it handled.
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
  UPDATE app.invitation SET accepted_at = now()
  WHERE id = ANY (invitations) AND accepted_at IS NULL;
  RETURN cardinality(invitations);
END;
$$;
