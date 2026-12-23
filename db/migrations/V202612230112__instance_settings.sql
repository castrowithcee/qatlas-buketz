-- Settings of the whole instance, one row per key. The catalog of the keys, with what a value has
-- to look like and what counts without a row, is in src/lib/instance-settings: a new key needs no
-- migration. Readable without an acting account, because the worker has none.

CREATE TABLE app.instance_setting (
  key        text        PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Read only for the runtime role: rows arise through the function below.
REVOKE INSERT, UPDATE, DELETE ON app.instance_setting FROM buketz_app;

-- expected is updated_at as it was read, null for a key without a row, so that one change does not
-- overwrite another unnoticed.
CREATE FUNCTION app.change_instance_setting(setting text, new_value jsonb, expected timestamptz)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  changed timestamptz;
BEGIN
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin changes settings' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Also two first changes of a key, which has no row to lock yet, run one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('instance-setting:' || setting, 0));
  SELECT s.updated_at INTO changed FROM app.instance_setting s WHERE s.key = setting;
  IF changed IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'conflict');
  END IF;
  INSERT INTO app.instance_setting (key, value) VALUES (setting, new_value)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = clock_timestamp();
  RETURN jsonb_build_object('status', 'changed');
END;
$$;
