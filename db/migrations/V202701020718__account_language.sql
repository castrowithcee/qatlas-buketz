-- The language the account has chosen. Without a row: none. The app knows the languages, so that one more needs no
-- migration.
CREATE TABLE app.account_language (
  account_id uuid NOT NULL PRIMARY KEY REFERENCES app.auth_user (id) ON DELETE CASCADE,
  locale     text NOT NULL CHECK (locale ~ '^[a-z]{2,3}$')
);
ALTER TABLE app.account_language ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_language_own ON app.account_language FOR ALL
  USING (account_id = (SELECT app.acting_account()));

-- Only a person has one, as every other choice of an account.
CREATE TRIGGER account_language_person BEFORE INSERT OR UPDATE OF account_id ON app.account_language
  FOR EACH ROW WHEN (NEW.account_id IS NOT NULL) EXECUTE FUNCTION app.refuse_agent_account('account_id');

-- The row of a deleted account stays, so no cascade removes this.
CREATE FUNCTION app.remove_account_language() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.account_language l WHERE l.account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_language AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_account_language();
