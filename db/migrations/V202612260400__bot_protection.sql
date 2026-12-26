-- Which protection against bots the forms and sign-ins of the apps of a workspace have: the one of Buketz itself, or
-- Cloudflare Turnstile with the keys of a widget that an admin keeps once for all of them.

CREATE TABLE app.workspace_bot_protection (
  workspace_id uuid    NOT NULL PRIMARY KEY REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Without keys ALTCHA takes the place of Turnstile, whatever is chosen here or for an app.
  protection   text    NOT NULL DEFAULT 'altcha' CHECK (protection IN ('altcha', 'turnstile')),
  site_key     text    CHECK (site_key ~ '^[A-Za-z0-9_-]{1,100}$'),
  -- Encrypted with BETTER_AUTH_SECRET, like the secrets of webhooks. No account ever reads it.
  secret       text,
  -- Keys that Cloudflare gives everybody for tests. They stop nobody.
  is_test      boolean NOT NULL DEFAULT false,
  version      integer NOT NULL DEFAULT 1,
  CHECK ((site_key IS NULL) = (secret IS NULL)),
  CHECK (site_key IS NOT NULL OR NOT is_test)
);
CREATE TRIGGER workspace_bot_protection_version BEFORE UPDATE ON app.workspace_bot_protection
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- Changes go through the functions below, and the secret comes out for the server alone, see app.app_turnstile.
REVOKE ALL ON app.workspace_bot_protection FROM buketz_app;
GRANT SELECT (workspace_id, protection, site_key, is_test, version) ON app.workspace_bot_protection TO buketz_app;
ALTER TABLE app.workspace_bot_protection ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspace_bot_protection_select ON app.workspace_bot_protection FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL AND app.has_workspace_permission(workspace_id, 'workspace_settings.manage'));

INSERT INTO app.workspace_bot_protection (workspace_id) SELECT w.id FROM app.workspace w;
-- As before, and with this one.
CREATE OR REPLACE FUNCTION app.create_workspace_setting() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.workspace_setting (workspace_id) VALUES (NEW.id);
  INSERT INTO app.workspace_bot_protection (workspace_id) VALUES (NEW.id);
  RETURN NULL;
END;
$$;

-- Holds the row for a change. Only in person with a confirmed second factor, as in app.change_trash_days. Internal.
CREATE FUNCTION app.hold_workspace_bot_protection(ws uuid) RETURNS app.workspace_bot_protection
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.workspace_bot_protection;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'workspace_settings.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an admin of the workspace changes its settings'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO stored FROM app.workspace_bot_protection s WHERE s.workspace_id = ws FOR UPDATE;
  RETURN stored;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.hold_workspace_bot_protection(uuid) FROM PUBLIC;

CREATE FUNCTION app.choose_bot_protection(ws uuid, choice text, expected integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored CONSTANT app.workspace_bot_protection := app.hold_workspace_bot_protection(ws);
BEGIN
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  UPDATE app.workspace_bot_protection s SET protection = choice WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;

-- Keeps the keys of a widget, or without any takes them away. The first ones are used at once, and without keys the
-- choice goes back to ALTCHA. That they are right has been checked by the server.
CREATE FUNCTION app.change_turnstile_keys(ws uuid, new_site_key text, new_secret text, test boolean, expected integer)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored CONSTANT app.workspace_bot_protection := app.hold_workspace_bot_protection(ws);
BEGIN
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  UPDATE app.workspace_bot_protection s
     SET site_key = new_site_key, secret = new_secret, is_test = test,
         protection = CASE WHEN new_site_key IS NULL THEN 'altcha' WHEN stored.site_key IS NULL THEN 'turnstile'
                           ELSE s.protection END
   WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;

-- ------------------------------------------------------------------------------------- what an app chooses for itself

-- Beside the access of the app and not in its document, so it counts at once. Without a row, as in every copy: the
-- protection of the workspace, and at the sign-in only after failures.
CREATE TABLE app.base_app_bot_protection (
  app_id            uuid    NOT NULL PRIMARY KEY,
  workspace_id      uuid    NOT NULL,
  base_id           uuid    NOT NULL,
  -- Null: that of the workspace.
  protection        text    CHECK (protection IN ('altcha', 'turnstile')),
  -- Asks at the sign-in of the app from the first attempt on.
  always_at_sign_in boolean NOT NULL DEFAULT false,
  FOREIGN KEY (app_id, base_id, workspace_id) REFERENCES app.base_app (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_app_bot_protection_workspace_id_idx ON app.base_app_bot_protection (workspace_id);
CREATE INDEX base_app_bot_protection_base_id_idx ON app.base_app_bot_protection (base_id);
REVOKE UPDATE, DELETE ON app.base_app_bot_protection FROM buketz_app;
GRANT UPDATE (protection, always_at_sign_in) ON app.base_app_bot_protection TO buketz_app;
ALTER TABLE app.base_app_bot_protection ENABLE ROW LEVEL SECURITY;
-- For those who may make the app public, and never for a token.
CREATE POLICY base_app_bot_protection_select ON app.base_app_bot_protection FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL AND base_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY base_app_bot_protection_insert ON app.base_app_bot_protection FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND app.may_build_apps(base_id));
CREATE POLICY base_app_bot_protection_update ON app.base_app_bot_protection FOR UPDATE
  USING (app.acting_token() IS NULL AND app.may_build_apps(base_id));

-- What the workspace of an app has chosen and whether it has keys, not which, for whoever manages the base of the app.
CREATE FUNCTION app.bot_protection_around_app(of_app uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('protection', w.protection, 'hasKeys', w.site_key IS NOT NULL)
    FROM app.base_app a JOIN app.workspace_bot_protection w ON w.workspace_id = a.workspace_id
   WHERE a.id = of_app AND app.acting_token() IS NULL AND app.has_place_permission(a.base_id, 'project.manage')
$$;

-- ------------------------------------------------------------------------------------- what counts for a visitor

-- The keys that protect an app, null where ALTCHA does. Internal.
CREATE FUNCTION app.app_turnstile(of_app uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('siteKey', w.site_key, 'encrypted', w.secret)
    FROM app.base_app a
    JOIN app.workspace_bot_protection w ON w.workspace_id = a.workspace_id AND w.site_key IS NOT NULL
    LEFT JOIN app.base_app_bot_protection p ON p.app_id = a.id
   WHERE a.id = of_app AND COALESCE(p.protection, w.protection) = 'turnstile'
$$;
REVOKE EXECUTE ON FUNCTION app.app_turnstile(uuid) FROM PUBLIC;

-- Of the forms of a public app, by its address. Only the server calls it, the secret goes no further than to Cloudflare.
CREATE FUNCTION app.app_turnstile_public(asked text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.app_turnstile(a.id) FROM app.public_app(app.app_at_address(asked)) a $$;

-- The same of the sign-in at an address, and whether it always asks. An address whose sign-in tells nobody of an app is
-- like one without an app.
CREATE FUNCTION app.sign_in_protection(asked text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('always', COALESCE(p.always_at_sign_in, false), 'turnstile', app.app_turnstile(t.id))
    FROM (SELECT app.app_told_at(asked) AS id) t
    LEFT JOIN app.base_app_bot_protection p ON p.app_id = t.id
$$;
