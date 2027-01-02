-- The areas in the bar of a phone, in the order of the account. Without a row: the default. The app knows the names.
CREATE TABLE app.account_phone_bar (
  account_id uuid   NOT NULL PRIMARY KEY REFERENCES app.auth_user (id) ON DELETE CASCADE,
  areas      text[] NOT NULL CHECK (cardinality(areas) BETWEEN 1 AND 5)
);
ALTER TABLE app.account_phone_bar ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_phone_bar_own ON app.account_phone_bar FOR ALL
  USING (account_id = (SELECT app.acting_account()));

-- Only a person has one, as every other choice of an account.
CREATE TRIGGER account_phone_bar_person BEFORE INSERT OR UPDATE OF account_id ON app.account_phone_bar
  FOR EACH ROW WHEN (NEW.account_id IS NOT NULL) EXECUTE FUNCTION app.refuse_agent_account('account_id');

-- The row of a deleted account stays, so no cascade removes this.
CREATE FUNCTION app.remove_account_phone_bar() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.account_phone_bar b WHERE b.account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_phone_bar AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_account_phone_bar();
