-- The rights of a token besides its levels, see src/lib/api/token-rights.ts. The API refuses the calls that need one.
-- The lookup of a token answers them too, so that no call asks twice.
DROP FUNCTION app.find_api_token(text);
CREATE FUNCTION app.find_api_token(hash text)
  RETURNS TABLE (user_id uuid, token_id uuid, read_only boolean, can_delete boolean, can_export boolean,
                 can_import boolean, request_limit integer, change_limit integer, concurrency_limit integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.user_id, t.id, t.read_only, t.can_delete, t.can_export, t.can_import,
         t.request_limit, t.change_limit, t.concurrency_limit
    FROM app.api_token t
    JOIN app.auth_user u ON u.id = t.user_id
   WHERE t.token_hash = hash AND t.revoked_at IS NULL AND u.locked_at IS NULL
$$;

-- A second barrier for the trash, which some calls reach on their way: taking a change of a base back, or the last
-- member who leaves a chat channel. What is deleted for good at once is only refused by the API.
CREATE FUNCTION app.require_token_delete() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.api_token t WHERE t.id = app.acting_token() AND t.can_delete) THEN
    RAISE EXCEPTION 'the token may not delete' USING ERRCODE = 'BZ003';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.require_token_delete() FROM PUBLIC;

DO $$
DECLARE
  content text;
BEGIN
  FOREACH content IN ARRAY ARRAY['task', 'page', 'board', 'file', 'base_app', 'base_table_with_trash',
      'base_field_with_trash', 'base_entry_with_trash', 'task_comment', 'base_comment', 'chat_channel', 'chat_message']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OF deleted_at ON app.%I
      FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
      EXECUTE FUNCTION app.require_token_delete()', content || '_token_delete', content);
  END LOOP;
END;
$$;
