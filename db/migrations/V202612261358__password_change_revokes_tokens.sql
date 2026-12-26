-- With a new password the person may also revoke all API tokens. In the same moment, so that a change that
-- fails leaves them as they are.

-- As the other two columns: told by the change, taken by the trigger and never stored.
ALTER TABLE app.auth_account
  ADD COLUMN revoke_tokens boolean CHECK (revoke_tokens IS NULL);

-- Definer: whoever sets the password acts for no account yet, so the policies would hide the tokens.
CREATE OR REPLACE FUNCTION app.follow_password() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.former_password IS NOT NULL AND NEW.former_password IS DISTINCT FROM OLD.password THEN
    RAISE EXCEPTION 'The password has changed in the meantime' USING ERRCODE = 'serialization_failure';
  END IF;
  DELETE FROM app.auth_session
   WHERE user_id = NEW.user_id AND id::text IS DISTINCT FROM NEW.changed_in;
  -- Links to set a password and sign-ins that wait for their second factor.
  DELETE FROM app.auth_verification WHERE value = NEW.user_id::text;
  IF NEW.revoke_tokens THEN
    -- The lock of createApiToken in src/lib/tokens: a token that is being created is found here, or its
    -- session has ended by the time it goes on.
    PERFORM pg_advisory_xact_lock(hashtext('api_token:' || NEW.user_id));
    UPDATE app.api_token SET revoked_at = now() WHERE user_id = NEW.user_id AND revoked_at IS NULL;
  END IF;
  IF NEW.changed_in IS NOT NULL THEN
    -- One mail may stand for several changes, and then tells if any of them revoked the tokens.
    INSERT INTO app.job (type, key, payload, max_attempts)
      VALUES ('accounts.password-mail', NEW.user_id,
              jsonb_build_object('accountId', NEW.user_id, 'tokensRevoked', NEW.revoke_tokens IS TRUE), 2147483647)
      ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
      DO UPDATE SET payload = excluded.payload WHERE NEW.revoke_tokens;
  END IF;
  NEW.changed_in := NULL;
  NEW.former_password := NULL;
  NEW.revoke_tokens := NULL;
  RETURN NEW;
END;
$$;
