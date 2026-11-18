-- An address that was invited into several workspaces before it had an account: accepting one
-- invitation creates or completes the account, and from then on the address is an existing
-- account. The remaining open invitations of the address then become memberships in the same
-- transaction (for existing accounts the membership arises at once) and count as accepted.
--
-- Like accept_workspace_invitation this is a narrow way around the policies, because accepting has
-- no session. The function only acts when the invitation named in p_accepted was accepted in the
-- current transaction (accepted_at = now() is the transaction start) and carries the address of
-- p_user. It inserts exactly what the open, unexpired invitations of that address state, never
-- changes an existing membership, and returns only a count.
CREATE FUNCTION app.accept_open_workspace_invitations(p_accepted uuid, p_user uuid)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  accepted integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM app.invitation i
    JOIN app.auth_user u ON u.id = p_user AND u.email = i.email
    WHERE i.id = p_accepted AND i.accepted_at = now()
  ) THEN
    RETURN 0;
  END IF;

  WITH open_invitations AS (
    UPDATE app.invitation o
       SET accepted_at = now()
      FROM app.auth_user u
     WHERE u.id = p_user
       AND o.email = u.email
       AND o.accepted_at IS NULL
       AND o.expires_at > now()
       AND o.workspace_id IS NOT NULL
    RETURNING o.workspace_id, o.role_id
  ), created AS (
    INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
    SELECT workspace_id, p_user, role_id FROM open_invitations
    ON CONFLICT (workspace_id, user_id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO accepted FROM open_invitations;
  RETURN accepted;
END;
$$;
