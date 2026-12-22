-- Wakes the open change streams (src/lib/sync/stream.ts). A notification carries only the id of a
-- workspace or an account: every role that may connect can listen, and what happened is read with
-- the rights of whoever is told.

CREATE FUNCTION app.notify_streams() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_streams',
    to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END) ->> TG_ARGV[0]);
  RETURN NULL;
END;
$$;

-- Deleted together with its workspace.
CREATE TRIGGER change_head_notify AFTER INSERT OR DELETE OR UPDATE OF last_seq ON app.change_head
  FOR EACH ROW EXECUTE FUNCTION app.notify_streams('workspace_id');

-- Signing out and revoking a token end the streams that were opened with them.
CREATE TRIGGER auth_session_notify AFTER DELETE ON app.auth_session
  FOR EACH ROW EXECUTE FUNCTION app.notify_streams('user_id');
CREATE TRIGGER api_token_notify AFTER DELETE ON app.api_token
  FOR EACH ROW EXECUTE FUNCTION app.notify_streams('user_id');
CREATE TRIGGER api_token_revocation_notify AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.revoked_at IS DISTINCT FROM NEW.revoked_at)
  EXECUTE FUNCTION app.notify_streams('user_id');
