-- Agents of an account. An agent keeps its name while its tokens come and go: every token belongs to exactly one, and
-- whoever acted with a token is shown as its agent. An agent has no rights of its own, they are those of the token.
--
-- What a token did keeps naming the token, by which its agent is found. app.api_token.name is the name of the agent and
-- follows it through a foreign key, and with it every copy of the name in the entries. The token has a label for itself.
--
-- An agent stays when it is deleted, because its entries go on naming it.

CREATE TABLE app.agent (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id     uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  name        text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 60),
  -- What it is for.
  description text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  -- For the foreign key of app.api_token.
  CONSTRAINT agent_id_name_key UNIQUE (id, name)
);
CREATE INDEX agent_user_id_idx ON app.agent (user_id);
CREATE UNIQUE INDEX agent_user_id_name_idx ON app.agent (user_id, lower(name)) WHERE deleted_at IS NULL;

ALTER TABLE app.api_token
  ADD COLUMN agent_id uuid,
  -- What tells the tokens of an agent apart, such as the device. Only the account itself sees it.
  ADD COLUMN label    text;

ALTER TABLE app.agent ENABLE ROW LEVEL SECURITY;

-- Own agents only, for the account in person. A token sees the agent it belongs to and changes none. No delete policy.
CREATE POLICY agent_select ON app.agent FOR SELECT
  USING (
    user_id = app.acting_account()
    AND (app.acting_token() IS NULL
      OR id = (SELECT t.agent_id FROM app.api_token t WHERE t.id = app.acting_token()))
  );
CREATE POLICY agent_insert ON app.agent FOR INSERT
  WITH CHECK (user_id = app.acting_account() AND app.acting_token() IS NULL);
CREATE POLICY agent_update ON app.agent FOR UPDATE
  USING (user_id = app.acting_account() AND app.acting_token() IS NULL)
  WITH CHECK (user_id = app.acting_account() AND app.acting_token() IS NULL);

-- ------------------------------------------------------------------------------------- copies of the name

-- Those that only app.delete_account changed so far, and the one of a pressed button.
CREATE FUNCTION app.rename_token_copies() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.task SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.task_comment SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.task_history SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.task_version SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.task_claim SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.base_history_line SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.automation_run SET pressed_token_name = NEW.name WHERE pressed_token_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_copied_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION app.rename_token_copies();

-- The audit log keeps the name of then, until the account is deleted, which also takes the secret of the token.
ALTER TABLE app.audit_entry ADD COLUMN token_name text;
CREATE INDEX audit_entry_token_idx ON app.audit_entry (token_id) WHERE token_id IS NOT NULL;
UPDATE app.audit_entry e SET token_name = t.name FROM app.api_token t WHERE t.id = e.token_id;

CREATE FUNCTION app.stamp_audit_token() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.token_name := (SELECT t.name FROM app.api_token t WHERE t.id = NEW.token_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER audit_entry_token BEFORE INSERT ON app.audit_entry
  FOR EACH ROW WHEN (NEW.token_id IS NOT NULL) EXECUTE FUNCTION app.stamp_audit_token();

DROP TRIGGER api_token_audit_name ON app.api_token;
CREATE OR REPLACE FUNCTION app.rename_audit_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.audit_item SET title = NEW.name WHERE title_id = NEW.id AND NOT is_gone;
  UPDATE app.audit_entry SET token_name = NEW.name WHERE token_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_audit_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.token_hash IS DISTINCT FROM NEW.token_hash) EXECUTE FUNCTION app.rename_audit_token();

REVOKE EXECUTE ON FUNCTION app.rename_token_copies(), app.stamp_audit_token() FROM PUBLIC;

-- ------------------------------------------------------------------------------------- tokens so far

-- The name itself if no agent of the account has it, otherwise with a number: 'Nachtlauf (2)'.
CREATE FUNCTION app.free_agent_name(account uuid, wanted text) RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  candidate text := wanted;
  suffix    text;
  n         integer := 1;
BEGIN
  WHILE EXISTS (SELECT 1 FROM app.agent a
                 WHERE a.user_id = account AND a.deleted_at IS NULL AND lower(a.name) = lower(candidate)) LOOP
    n := n + 1;
    suffix := ' (' || n || ')';
    candidate := rtrim(left(wanted, 60 - char_length(suffix))) || suffix;
  END LOOP;
  RETURN candidate;
END;
$$;

-- Every token gets an agent with its name. Of several with the same name an active one keeps it, and nobody gets a name
-- that another token already has. The tokens of a deleted account all have the same one.
DO $$
DECLARE
  t     record;
  added uuid;
BEGIN
  FOR t IN
    SELECT k.id, k.user_id, k.name, k.created_at, u.deleted_at
      FROM (SELECT x.*, row_number() OVER (PARTITION BY x.user_id, lower(x.name)
                                           ORDER BY x.revoked_at IS NOT NULL, x.created_at, x.id) AS n
              FROM app.api_token x) k
      JOIN app.auth_user u ON u.id = k.user_id
     ORDER BY k.n, k.id
  LOOP
    INSERT INTO app.agent (user_id, name, created_at, deleted_at)
    VALUES (t.user_id, CASE WHEN t.deleted_at IS NULL THEN app.free_agent_name(t.user_id, t.name) ELSE t.name END,
            t.created_at, t.deleted_at)
    RETURNING id INTO added;
    UPDATE app.api_token k SET agent_id = a.id, label = k.name, name = a.name
      FROM app.agent a WHERE a.id = added AND k.id = t.id;
  END LOOP;
END;
$$;

ALTER TABLE app.api_token
  ALTER COLUMN agent_id SET NOT NULL,
  ALTER COLUMN label SET NOT NULL,
  ADD CONSTRAINT api_token_label_check CHECK (btrim(label) <> '' AND char_length(label) <= 60),
  -- Renames the tokens with their agent. Deferred, because app.delete_account renames them before their agents.
  ADD CONSTRAINT api_token_agent_fkey FOREIGN KEY (agent_id, name) REFERENCES app.agent (id, name)
    ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX api_token_agent_id_idx ON app.api_token (agent_id);

-- ------------------------------------------------------------------------------------- agents and their tokens

-- A new token is given the name that tells it apart, and takes that of its agent. Without an agent it gets one of its
-- own. Runs as whoever creates it, so that the policies of app.agent apply.
CREATE FUNCTION app.give_token_agent() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.label := COALESCE(NEW.label, NEW.name);
  IF NEW.agent_id IS NULL THEN
    NEW.agent_id := gen_random_uuid();
    NEW.name := app.free_agent_name(NEW.user_id, NEW.name);
    INSERT INTO app.agent (id, user_id, name) VALUES (NEW.agent_id, NEW.user_id, NEW.name);
    RETURN NEW;
  END IF;
  -- Waits for whoever renames or deletes it.
  SELECT a.name INTO NEW.name FROM app.agent a
   WHERE a.id = NEW.agent_id AND a.user_id = NEW.user_id AND a.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the token needs an agent of its account' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER api_token_agent BEFORE INSERT ON app.api_token
  FOR EACH ROW EXECUTE FUNCTION app.give_token_agent();
CREATE TRIGGER api_token_agent_immutable BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.agent_id IS DISTINCT FROM NEW.agent_id) EXECUTE FUNCTION app.api_token_keep_restriction();

CREATE TRIGGER agent_account BEFORE INSERT ON app.agent
  FOR EACH ROW EXECUTE FUNCTION app.check_account_open('user_id', 'unlocked');

-- The app revokes its tokens first, in the same transaction.
CREATE FUNCTION app.check_agent_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.deleted_at IS NULL
     OR EXISTS (SELECT 1 FROM app.api_token t WHERE t.agent_id = NEW.id AND t.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'a deleted agent has no valid token and does not come back' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER agent_end BEFORE UPDATE ON app.agent
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.check_agent_end();

-- What app.delete_account does to the tokens before, for their agents. An agent keeps its row for the entries.
CREATE FUNCTION app.forget_agents() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone CONSTANT text := 'Gelöschtes Token';
BEGIN
  UPDATE app.agent SET name = gone, description = '', deleted_at = COALESCE(deleted_at, now()) WHERE user_id = NEW.id;
  UPDATE app.api_token SET label = gone WHERE user_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_agents AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.forget_agents();

REVOKE EXECUTE ON FUNCTION app.check_agent_end(), app.forget_agents() FROM PUBLIC;

-- ------------------------------------------------------------------------------------- reading the audit log

-- As before, with the name of then.
CREATE OR REPLACE FUNCTION app.audit_actor(e app.audit_entry, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  RETURN (SELECT jsonb_build_object(
    'type', e.actor,
    'account', CASE WHEN e.account_id IS NOT NULL THEN COALESCE((
      SELECT jsonb_build_object('id', u.id, 'name', u.name, 'deleted', u.deleted_at IS NOT NULL)
        FROM app.auth_user u WHERE u.id = e.account_id),
      jsonb_build_object('id', e.account_id, 'name', 'Gelöschtes Konto', 'deleted', true)) END,
    'token', CASE WHEN e.token_id IS NOT NULL THEN COALESCE((
      SELECT jsonb_build_object('id', t.id, 'name', COALESCE(e.token_name, t.name), 'deleted', u.deleted_at IS NOT NULL)
        FROM app.api_token t JOIN app.auth_user u ON u.id = t.user_id WHERE t.id = e.token_id),
      jsonb_build_object('id', e.token_id, 'name', 'Gelöschtes Token', 'deleted', true)) END,
    'automation', CASE WHEN e.automation_id IS NOT NULL THEN jsonb_build_object('id', (
      SELECT a.id FROM app.automation a
       WHERE a.id = e.automation_id AND app.audit_shows(is_owner, places, a.place_id, NULL, false))) END));
END;
$$;

-- As before, with one choice for each agent instead of one for each of its tokens.
CREATE OR REPLACE FUNCTION app.read_audit_filters(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  reader record;
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);
  RETURN (
    WITH actors AS MATERIALIZED (
      SELECT DISTINCT e.account_id, e.token_id FROM app.audit_entry e
       WHERE e.workspace_id = ws AND e.starts_line AND e.account_id IS NOT NULL),
    accounts AS (
      SELECT a.account_id AS id, COALESCE(u.name, 'Gelöschtes Konto') AS name
        FROM (SELECT DISTINCT account_id FROM actors) a LEFT JOIN app.auth_user u ON u.id = a.account_id)
    SELECT jsonb_build_object(
      'accounts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name)
                     ORDER BY lower(a.name), a.id), '[]') FROM accounts a),
      'tokens', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'id', o.token_id, 'name', COALESCE(o.name, 'Gelöschtes Token'), 'account', o.account)
                     ORDER BY lower(o.account), lower(o.name), o.token_id), '[]')
                   FROM (SELECT DISTINCT ON (x.account_id, COALESCE(t.agent_id, x.token_id))
                                x.token_id, t.name, a.name AS account
                           FROM actors x JOIN accounts a ON a.id = x.account_id
                           LEFT JOIN app.api_token t ON t.id = x.token_id
                          WHERE x.token_id IS NOT NULL
                          ORDER BY x.account_id, COALESCE(t.agent_id, x.token_id), t.created_at, x.token_id) o),
      'places', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'name', n.name)
                     ORDER BY lower(n.name), n.id), '[]')
                   FROM (SELECT p.id, 'project' AS kind, p.name FROM app.project p WHERE p.workspace_id = ws
                         UNION ALL
                         SELECT t.id, 'teamspace', t.name FROM app.teamspace t WHERE t.workspace_id = ws
                         UNION ALL
                         SELECT b.id, 'base', b.name FROM app.base b WHERE b.workspace_id = ws) n
                  WHERE app.audit_shows(reader.is_owner, reader.places, n.id, NULL, false)
                    AND NOT EXISTS (SELECT 1 FROM app.trashed_place x
                                     WHERE x.place_id = n.id AND x.purge_started_at IS NOT NULL))));
END;
$$;

-- As before, but a token stands for its agent, and the search also finds the name of then.
CREATE OR REPLACE FUNCTION app.read_audit_lines(
  ws uuid, of_actions text[], of_accounts uuid[], of_tokens uuid[], of_places uuid[], of_channels text[],
  since timestamptz, until timestamptz, search text, before_at timestamptz, before_id bigint, most integer
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  -- By what is asked for: most conditions fall away.
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  pattern   CONSTANT text := app.audit_pattern(search);
  reader    record;
  -- Lines that go on into the time asked for, those with a task that is at one of the places as well, by filter and by
  -- name, and those with a title that is found.
  carried   uuid[];
  start     timestamptz := COALESCE(since, '-infinity');
  placed    uuid[];
  named     uuid[];
  hits      uuid[] := '{}';
  -- The titles are searched from the newest on, in steps that grow, until the lines with a hit fill the answer.
  step      integer := 2000;
  last_item bigint := 9223372036854775807;
  entries   bigint[];
  items     integer;
  -- No line that begins later has a hit that is not known yet.
  known_from timestamptz := '-infinity';
  chosen    bigint[];
  named_accounts uuid[];
  named_tokens   uuid[];
  named_places   uuid[];
  -- Lines that concern one of the accounts found by name.
  concerned      uuid[];
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);

  IF of_tokens IS NOT NULL THEN
    -- One stands for its agent, whose other tokens count as well.
    of_tokens := of_tokens || ARRAY(
      SELECT t.id FROM app.api_token t
       WHERE t.agent_id IN (SELECT o.agent_id FROM app.api_token o WHERE o.id = ANY (of_tokens)));
  END IF;

  IF since IS NOT NULL THEN
    -- A line has something at least every ten minutes.
    carried := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_entry e
                      WHERE e.workspace_id = ws AND e.at >= since AND e.at < since + interval '10 minutes'
                        AND e.at < COALESCE(until, 'infinity') AND NOT e.starts_line);
    start := LEAST(since, (SELECT min(e.at) FROM app.audit_entry e WHERE e.line_id = ANY (carried) AND e.starts_line));
  END IF;

  IF of_places IS NOT NULL THEN
    -- A hidden one is as good as one that does not exist.
    of_places := ARRAY(SELECT p.id FROM unnest(of_places) p (id)
                        WHERE app.audit_shows(reader.is_owner, reader.places, p.id, NULL, false));
    placed := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                     WHERE i.workspace_id = ws AND i.other_place_ids && of_places);
  END IF;

  IF search IS NOT NULL THEN
    named_accounts := ARRAY(SELECT u.id FROM app.auth_user u WHERE lower(u.name) LIKE pattern);
    named_tokens := ARRAY(SELECT t.id FROM app.api_token t WHERE lower(t.name) LIKE pattern);
    named_places := ARRAY(
      SELECT n.id FROM (SELECT p.id, p.name FROM app.project p WHERE p.workspace_id = ws
                        UNION ALL SELECT t.id, t.name FROM app.teamspace t WHERE t.workspace_id = ws
                        UNION ALL SELECT b.id, b.name FROM app.base b WHERE b.workspace_id = ws) n
       WHERE lower(n.name) LIKE pattern AND app.audit_shows(reader.is_owner, reader.places, n.id, NULL, false)
         AND NOT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = n.id AND x.purge_started_at IS NOT NULL));
    named := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                    WHERE i.workspace_id = ws AND i.other_place_ids && named_places);
    concerned := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                        WHERE i.workspace_id = ws AND i.subject_account_id = ANY (named_accounts)
                          AND app.audit_shows(reader.is_owner, reader.places, i.place_id, i.other_place_ids, i.is_gone));
  END IF;

  LOOP
    IF search IS NOT NULL THEN
      SELECT array_agg(DISTINCT x.entry_id), min(x.id), count(*) INTO entries, last_item, items
        FROM (SELECT i.id, i.entry_id FROM app.audit_item i
               WHERE i.workspace_id = ws AND i.id < last_item AND i.search_title LIKE pattern
                 AND app.audit_shows(reader.is_owner, reader.places, i.place_id, i.other_place_ids, i.is_gone)
               ORDER BY i.id DESC LIMIT step) x;
      hits := hits || ARRAY(SELECT DISTINCT e.line_id FROM app.audit_entry e WHERE e.id = ANY (entries));
      -- Statements at the same time do not get their numbers in the order of their times.
      known_from := CASE WHEN items < step THEN '-infinity' ELSE (
        SELECT e.at + interval '1 minute' FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
         WHERE i.id = last_item) END;
      step := step * 10;
    END IF;
    chosen := ARRAY(
      SELECT h.id FROM app.audit_entry h
       WHERE h.workspace_id = ws AND h.starts_line
         AND h.at >= GREATEST(start, known_from) AND h.at < COALESCE(until, 'infinity')
         AND (h.at, h.id) < (COALESCE(before_at, 'infinity'), COALESCE(before_id, 0))
         AND (since IS NULL OR h.at >= since OR h.line_id = ANY (carried))
         AND (of_actions IS NULL OR h.action = ANY (of_actions))
         AND (of_channels IS NULL OR h.channel = ANY (of_channels))
         AND (num_nonnulls(of_accounts, of_tokens) = 0 OR h.account_id = ANY (of_accounts) OR h.token_id = ANY (of_tokens))
         AND (of_places IS NULL OR h.place_id = ANY (of_places) OR h.line_id = ANY (placed))
         AND (search IS NULL OR h.account_id = ANY (named_accounts) OR h.token_id = ANY (named_tokens)
           OR lower(h.token_name) LIKE pattern
           OR h.place_id = ANY (named_places) OR h.line_id = ANY (named) OR h.line_id = ANY (hits)
           OR h.line_id = ANY (concerned))
         AND h.id = (SELECT x.id FROM app.audit_entry x WHERE x.line_id = h.line_id ORDER BY x.id LIMIT 1)
       ORDER BY h.at DESC, h.id DESC LIMIT most);
    EXIT WHEN known_from = '-infinity' OR cardinality(chosen) = most;
  END LOOP;

  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'cursor', jsonb_build_object('at', ((extract(epoch FROM h.at) * 1000000)::bigint)::text, 'id', h.id::text),
             'item', jsonb_build_object(
               'id', h.line_id, 'action', h.action, 'actor', app.audit_actor(h.entry, reader.is_owner, reader.places),
               'channel', h.channel, 'reason', h.reason,
               'place', app.audit_place(h.place_id,
                                        app.audit_shows(reader.is_owner, reader.places, h.place_id, NULL, false)),
               'startedAt', to_char(h.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'endedAt', to_char(n.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'count', n.objects, 'kinds', n.kinds,
               'content', CASE WHEN n.objects = 1 THEN (
                 SELECT app.audit_content(h.entry, i, reader.is_owner, reader.places)
                   FROM app.audit_item i WHERE i.entry_id = h.id LIMIT 1) END))
             ORDER BY h.at DESC, h.id DESC), '[]')
      FROM (SELECT x.*, x AS entry FROM app.audit_entry x WHERE x.id = ANY (chosen)) h
     CROSS JOIN LATERAL (
       SELECT sum(k.objects) AS objects, max(k.ended_at) AS ended_at,
              jsonb_agg(jsonb_build_object('kind', k.object_kind, 'final', k.is_final, 'count', k.objects)
                        ORDER BY k.objects DESC, k.object_kind, k.is_final) AS kinds
         FROM (SELECT x.object_kind, x.is_final, sum(x.objects) AS objects, max(x.at) AS ended_at
                 FROM app.audit_entry x WHERE x.line_id = h.line_id GROUP BY x.object_kind, x.is_final) k) n);
END;
$$;

-- ------------------------------------------------------------------------------------- numbers of a workspace

-- As before, but an agent with several tokens counts once.
CREATE OR REPLACE FUNCTION app.refresh_workspace_usage(ws uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  today CONSTANT date := (now() AT TIME ZONE 'UTC')::date;
  told app.workspace_usage;
  places uuid[];
  sizes bigint[];
BEGIN
  PERFORM app.only_for_worker();
  -- Another worker is at it.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('workspace-usage:' || ws::text, 0)) THEN
    RETURN;
  END IF;
  SELECT * INTO told FROM app.workspace_usage u WHERE u.workspace_id = ws;
  IF told.calculated_at > now() - interval '1 hour' THEN
    RETURN;
  END IF;

  told.workspace_id := ws;
  told.calculated_at := now();
  SELECT count(*) FILTER (WHERE r.key IS DISTINCT FROM 'guest'), count(*) FILTER (WHERE r.key = 'guest')
    INTO told.members, told.guests
    FROM app.workspace_member m LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
   WHERE m.workspace_id = ws;
  SELECT count(*) FILTER (WHERE p.archived_at IS NULL), count(p.archived_at)
    INTO told.projects, told.archived_projects
    FROM app.project p JOIN app.place pl ON pl.id = p.id
   WHERE p.workspace_id = ws AND pl.area_id IS NULL AND NOT app.is_place_trashed(p.id);
  told.pages := (
    SELECT count(*) FROM app.page g JOIN app.place pl ON pl.id = g.place_id
     WHERE g.workspace_id = ws AND g.deleted_at IS NULL AND pl.kind = 'teamspace' AND NOT app.is_place_trashed(pl.id));

  WITH team AS MATERIALIZED (
    SELECT s.place_id, s.in_trash, sum(s.bytes)::bigint AS bytes FROM app.stored_bytes(ws) s
     WHERE s.area_id IS NULL AND s.bytes > 0 GROUP BY 1, 2)
  SELECT array_agg(t.place_id ORDER BY t.place_id) FILTER (WHERE t.place_id IS NOT NULL AND NOT t.in_trash),
         array_agg(t.bytes ORDER BY t.place_id) FILTER (WHERE t.place_id IS NOT NULL AND NOT t.in_trash),
         COALESCE(sum(t.bytes) FILTER (WHERE t.place_id IS NOT NULL AND t.in_trash), 0),
         COALESCE(sum(t.bytes) FILTER (WHERE t.place_id IS NULL), 0)
    INTO places, sizes, told.trash_bytes, told.other_bytes
    FROM team t;

  IF told.weekly_at IS NULL OR told.weekly_at <= now() - interval '7 days' THEN
    told.weekly_at := now();
    told.first_day := today - 30;
    told.last_day := today - 1;
    -- People are the owners of the areas, also former ones, whoever has put a file there.
    told.personal_bytes := (
      SELECT app.told_number(sum(p.bytes), count(DISTINCT p.account_id), 104857600)
        FROM (SELECT COALESCE(pe.owner_id, d.member_id) AS account_id, s.bytes
                FROM app.stored_bytes(ws) s
                JOIN app.personal pe ON pe.id = s.area_id
                LEFT JOIN app.personal_departure d ON d.area_id = pe.id
              UNION ALL
              SELECT e.account_id, e.size FROM app.personal_export e WHERE e.workspace_id = ws) p
       WHERE p.bytes > 0);
    told.agents := (
      SELECT app.told_number(count(DISTINCT t.agent_id), count(DISTINCT t.user_id), 5)
        FROM app.api_token t
        JOIN app.workspace_member m ON m.workspace_id = ws AND m.user_id = t.user_id
        JOIN app.auth_user a ON a.id = t.user_id AND a.locked_at IS NULL
       WHERE t.revoked_at IS NULL
         AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR EXISTS (
           SELECT 1 FROM app.place pl
            WHERE pl.id = ANY (t.project_ids) AND pl.workspace_id = ws
              AND NOT app.is_private_place(pl.id) AND NOT app.is_place_trashed(pl.id))));
    WITH work AS MATERIALIZED (
      SELECT DISTINCT w.kind, w.object_id, (w.at AT TIME ZONE 'UTC')::date AS day, w.account_id, w.by_agent, w.completes
        FROM app.team_work(ws, told.first_day::timestamp AT TIME ZONE 'UTC', today::timestamp AT TIME ZONE 'UTC') w
    ), active AS (
      SELECT app.told_number(count(DISTINCT w.account_id), count(DISTINCT w.account_id), 5) AS members FROM work w
    ), completed AS (
      -- Those that are still done.
      SELECT app.told_number(count(DISTINCT w.object_id), count(DISTINCT w.account_id), 5) AS tasks
        FROM work w JOIN app.task t ON t.id = w.object_id
        JOIN app.task_status s ON s.id = t.status_id AND s.category = 'done'
       WHERE w.completes
    ), edited AS (
      SELECT app.told_number(count(DISTINCT w.object_id), count(DISTINCT w.account_id), 5) AS pages
        FROM work w WHERE w.kind = 'page'
    ), shared AS (
      -- An object that somebody changed on a day counts once, however often they did.
      SELECT CASE WHEN count(DISTINCT c.account_id) FILTER (WHERE c.by_agent) >= 3
                   AND count(DISTINCT c.account_id) FILTER (WHERE NOT c.by_agent) >= 3
                  THEN round(count(*) FILTER (WHERE c.by_agent) * 10.0 / count(*)) * 10 END AS percent
        FROM (SELECT DISTINCT w.kind, w.object_id, w.day, w.account_id, w.by_agent FROM work w) c)
    SELECT a.members, c.tasks, e.pages, s.percent
      INTO told.active_members, told.completed_tasks, told.edited_pages, told.agent_share
      FROM active a, completed c, edited e, shared s;
  END IF;

  -- Only now, so that nobody waits for the counting. From the outside in: the rows here go with their place and their
  -- workspace, and whoever deletes one of these holds it first.
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM app.lock_places(places);
  DELETE FROM app.workspace_usage_place u WHERE u.workspace_id = ws;
  WITH added AS (
    INSERT INTO app.workspace_usage_place (place_id, workspace_id, bytes)
      SELECT pl.id, ws, n.bytes FROM unnest(places, sizes) AS n (id, bytes) JOIN app.place pl ON pl.id = n.id
      RETURNING bytes)
  SELECT COALESCE(sum(a.bytes), 0) INTO told.places_bytes FROM added a;
  INSERT INTO app.workspace_usage AS u (
      workspace_id, calculated_at, members, guests, projects, archived_projects, pages, places_bytes, trash_bytes,
      other_bytes, weekly_at, first_day, last_day, personal_bytes, agents, active_members, completed_tasks,
      edited_pages, agent_share)
    VALUES (
      told.workspace_id, told.calculated_at, told.members, told.guests, told.projects, told.archived_projects,
      told.pages, told.places_bytes, told.trash_bytes, told.other_bytes, told.weekly_at, told.first_day,
      told.last_day, told.personal_bytes, told.agents, told.active_members, told.completed_tasks,
      told.edited_pages, told.agent_share)
    ON CONFLICT (workspace_id) DO UPDATE SET
      calculated_at = excluded.calculated_at, members = excluded.members, guests = excluded.guests,
      projects = excluded.projects, archived_projects = excluded.archived_projects, pages = excluded.pages,
      places_bytes = excluded.places_bytes, trash_bytes = excluded.trash_bytes, other_bytes = excluded.other_bytes,
      weekly_at = excluded.weekly_at, first_day = excluded.first_day, last_day = excluded.last_day,
      personal_bytes = excluded.personal_bytes, agents = excluded.agents, active_members = excluded.active_members,
      completed_tasks = excluded.completed_tasks, edited_pages = excluded.edited_pages,
      agent_share = excluded.agent_share;
END;
$$;
