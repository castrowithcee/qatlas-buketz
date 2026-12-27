-- As before (V202612242005), but whether the account has the right and whether the place is in the trash come from one
-- expression and so from one snapshot. Asked one after the other, restoring the place in between looked like a lost
-- right and paused the webhook.
CREATE OR REPLACE FUNCTION app.next_webhook_delivery(w uuid, run uuid) RETURNS TABLE (delivery uuid, account uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hook  app.webhook;
  place uuid;
  state text;
BEGIN
  UPDATE app.webhook h SET busy_by = run, busy_until = now() + interval '30 seconds'
   WHERE h.id = w AND (h.busy_by = run OR h.busy_until IS NULL OR h.busy_until < now())
  RETURNING h.* INTO hook;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  place := COALESCE(hook.project_id, hook.base_id);
  state := CASE WHEN app.may_run_webhook(hook.account_id, place) THEN 'allowed'
                WHEN app.is_place_trashed(place) THEN 'trashed'
                ELSE 'access_lost' END;
  IF state = 'access_lost' THEN
    PERFORM app.pause_webhook(w, 'access_lost');
  END IF;
  IF state <> 'allowed' THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT d.id, hook.account_id FROM app.webhook_delivery d
   WHERE d.webhook_id = w AND d.status = 'pending' AND d.next_attempt_at <= now()
     AND (d.event = 'webhook.test'
       OR (hook.paused_at IS NULL AND (hook.retry_at IS NULL OR hook.retry_at <= now())))
   -- One that keeps failing must not hold up the others.
   ORDER BY d.attempts, d.seq LIMIT 1;
END;
$$;
