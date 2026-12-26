-- What an account opens tasks and other items with an address as. Without a row: beside the view.
CREATE TABLE app.account_open_as (
  account_id uuid NOT NULL PRIMARY KEY REFERENCES app.auth_user (id) ON DELETE CASCADE,
  open_as    text NOT NULL CHECK (open_as IN ('side', 'popup', 'whole'))
);
ALTER TABLE app.account_open_as ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_open_as_own ON app.account_open_as FOR ALL
  USING (account_id = (SELECT app.acting_account()));

-- The row of a deleted account stays, so no cascade removes this.
CREATE FUNCTION app.remove_account_open_as() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.account_open_as o WHERE o.account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_open_as AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_account_open_as();
