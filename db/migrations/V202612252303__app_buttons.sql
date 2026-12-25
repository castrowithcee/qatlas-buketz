-- Pressing a button in an app sets off its rule for an entry that the page shows. The access to edit in the app is
-- enough, the rule acts for its own account as ever.

-- What app.press_base_button does behind its checks, for the acting account. Internal.
CREATE FUNCTION app.press_rule(of_rule uuid, entry uuid) RETURNS TABLE (outcome text, run uuid, status text)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor CONSTANT uuid := app.acting_account();
  rule  app.automation;
  found_run uuid;
  found_status text;
BEGIN
  -- Waits for a change of the rule, which drops what waits.
  SELECT r.* INTO rule FROM app.automation r WHERE r.id = of_rule FOR SHARE;
  -- One that cannot act is only refused here, app.tend_automations halts it: the answer undoes what this does.
  IF rule.id IS NULL OR rule.paused_at IS NOT NULL OR rule.trigger_type <> 'entry.button_pressed'
     OR rule.table_id IS DISTINCT FROM (SELECT e.table_id FROM app.base_entry e WHERE e.id = entry)
     OR app.is_automation_at_rest(rule) OR app.automation_fault(rule) IS NOT NULL THEN
    RETURN QUERY SELECT 'unavailable', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  -- One after the other for this rule and entry, with those of the base, also when pressed at the same time.
  PERFORM pg_advisory_xact_lock(hashtextextended('button:' || rule.id || ':' || entry, 0));
  SELECT w.id, w.status INTO found_run, found_status FROM app.automation_run w
   WHERE w.automation_id = rule.id AND w.object_id = entry AND w.pressers IS NOT NULL
     AND (w.status = 'waiting'
          OR w.status <> 'canceled' AND w.created_at > clock_timestamp() - interval '5 seconds')
   ORDER BY w.seq DESC LIMIT 1;
  IF found_run IS NOT NULL THEN
    UPDATE app.automation_run w SET pressers = w.pressers || actor
     WHERE w.id = found_run AND actor <> ALL (w.pressers);
  ELSE
    INSERT INTO app.automation_run AS w (automation_id, workspace_id, object_type, object_id, occasion,
      happened_at, created_at, pressed_by, pressed_token_id, pressed_token_name, pressers)
    VALUES (rule.id, rule.workspace_id, 'base_entry', entry, 'event:' || gen_random_uuid(), clock_timestamp(),
      clock_timestamp(), actor, app.acting_token(),
      (SELECT a.name FROM app.api_token a WHERE a.id = app.acting_token()), ARRAY[actor])
    RETURNING w.id, w.status INTO found_run, found_status;
  END IF;
  RETURN QUERY SELECT 'pressed', found_run, found_status;
END;
$$;

-- The rule of a button that the app shows the acting account, null without one. Internal.
CREATE FUNCTION app.app_button_rule(of_app uuid, of_page text, of_block text) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (b.block ->> 'ruleId')::uuid
    FROM app.app_access(of_app) x
   CROSS JOIN LATERAL app.app_block(x.app_id, x.grants, x.manages, of_page, of_block, 'button') b
   WHERE b.shown IS NOT NULL
$$;
REVOKE EXECUTE ON FUNCTION app.press_rule(uuid, uuid), app.app_button_rule(uuid, text, text) FROM PUBLIC;

-- Presses the button for an entry of the page. As app.press_base_button, with forbidden for whoever only reads in the
-- app, and not_found the same for a button, an entry and an app that is held back or was never there.
CREATE FUNCTION app.press_app_button(of_app uuid, of_page text, of_block text, entry uuid)
  RETURNS TABLE (outcome text, run uuid, status text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  rule   uuid := app.app_button_rule(of_app, of_page, of_block);
  denied text;
  reason text;
BEGIN
  IF rule IS NOT NULL THEN
    BEGIN
      SELECT h.refused INTO denied FROM app.hold_entry_of_app(of_app, of_page, NULL, entry) h;
    EXCEPTION WHEN check_violation OR insufficient_privilege THEN
      GET STACKED DIAGNOSTICS reason = CONSTRAINT_NAME;
      IF reason NOT IN ('base_locked', 'base_restricted') THEN
        RAISE;
      END IF;
      denied := 'forbidden';
    END;
    -- Another version may have come before the lock.
    rule := app.app_button_rule(of_app, of_page, of_block);
  END IF;
  IF rule IS NULL OR denied IS NOT NULL THEN
    RETURN QUERY SELECT CASE WHEN rule IS NULL THEN 'not_found' ELSE denied END, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT p.* FROM app.press_rule(rule, entry) p;
END;
$$;

-- What became of a press of the acting account, as app.base_button_run. No row without the access to edit, nor once the
-- page does not show the entry any more.
CREATE FUNCTION app.app_button_run(of_app uuid, of_page text, of_block text, entry uuid, run uuid)
  RETURNS TABLE (status text, reason text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.status,
         CASE WHEN w.status = 'waiting' THEN NULL
              WHEN w.reason = 'entry_unavailable' THEN w.reason
              WHEN w.status = 'done' THEN CASE WHEN w.reason IS NOT NULL THEN 'nothing_to_do' END
              ELSE 'not_possible' END
    FROM app.app_access(of_app) x
    JOIN app.automation_run w ON w.id = run AND w.object_id = entry AND x.account_id = ANY (w.pressers)
                             AND w.automation_id = app.app_button_rule(of_app, of_page, of_block)
   CROSS JOIN LATERAL app.app_source(x.app_id, x.account_id, x.grants, x.manages, of_page, NULL, true) s
   WHERE x.level = 'edit' AND EXISTS (
     SELECT 1 FROM app.page_of_entries(s.table_id, jsonb_build_object(
       'filters', s.filters, 'fields', '[]'::jsonb, 'limit', 1, 'entry', entry), s.reach))
$$;
