-- An account removes a notification by taking it out of the app, see removeNotification.
GRANT UPDATE (in_app) ON app.notification TO buketz_app;

-- As before, but what was read or removed in the meantime does not show again.
CREATE OR REPLACE FUNCTION app.give_up_push(note uuid, device uuid, gone boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker sends' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF gone THEN
    DELETE FROM app.push_device d WHERE d.id = device;
  END IF;
  UPDATE app.notification n SET in_app = true WHERE n.id = note AND NOT n.in_app AND n.read_at IS NULL;
END;
$$;
