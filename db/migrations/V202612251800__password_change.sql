-- What a new password means for the account, in the same moment as the password itself: only what comes
-- after it counts, and the session it was changed in.

-- Told by a change with the former password and never stored, the trigger takes both.
ALTER TABLE app.auth_account
  ADD COLUMN changed_in text CHECK (changed_in IS NULL),
  ADD COLUMN former_password text CHECK (former_password IS NULL);

CREATE FUNCTION app.follow_password() RETURNS trigger
  LANGUAGE plpgsql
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
  IF NEW.changed_in IS NOT NULL THEN
    INSERT INTO app.job (type, key, payload, max_attempts)
      VALUES ('accounts.password-mail', NEW.user_id, jsonb_build_object('accountId', NEW.user_id), 2147483647)
      ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL DO NOTHING;
  END IF;
  NEW.changed_in := NULL;
  NEW.former_password := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER auth_account_password BEFORE UPDATE OF password ON app.auth_account
  FOR EACH ROW EXECUTE FUNCTION app.follow_password();
