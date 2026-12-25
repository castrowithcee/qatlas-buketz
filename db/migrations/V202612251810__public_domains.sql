-- The domain of a public share of a whole teamspace. A domain is served only while a DNS record proves
-- that whoever entered it controls it. Anybody may enter any domain, so an entry alone locks nobody out:
-- only one of them can hold it confirmed.

ALTER TABLE app.public_share ADD CONSTRAINT public_share_workspace_key UNIQUE (id, workspace_id);

CREATE TABLE app.public_domain (
  id           uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  share_id     uuid        NOT NULL UNIQUE,
  -- Lower case, Punycode, without a dot at the end.
  hostname     text        NOT NULL CHECK (char_length(hostname) <= 245
                 AND hostname ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'),
  -- The value of the TXT record on _buketz.<hostname>.
  proof        text        NOT NULL CHECK (proof ~ '^[A-Za-z0-9_-]{22,64}$'),
  -- Confirmed since, null while it holds the domain for nobody.
  verified_at  timestamptz,
  seen_at      timestamptz,
  -- Since when the record is missing. Served for seven more days.
  lost_at      timestamptz,
  loss_told    boolean     NOT NULL DEFAULT false,
  checked_at   timestamptz,
  FOREIGN KEY (share_id, workspace_id) REFERENCES app.public_share (id, workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX public_domain_verified_idx ON app.public_domain (hostname) WHERE verified_at IS NOT NULL;
CREATE INDEX public_domain_hostname_idx ON app.public_domain (hostname);
CREATE INDEX public_domain_workspace_id_idx ON app.public_domain (workspace_id);

-- What is proven is written by app.note_public_domain alone. Another name is another row.
REVOKE INSERT, UPDATE ON app.public_domain FROM buketz_app;
GRANT INSERT (id, workspace_id, share_id, hostname, proof) ON app.public_domain TO buketz_app;

-- Every name that was ever confirmed, for good and without whose it was. Such a name never shows the app, also not
-- after its end. An entry without a proof is not noted, or anybody could shut a name that the instance answers under.
-- Written by app.note_public_domain and read by the function below, by nobody else.
CREATE TABLE app.public_domain_name (
  hostname     text        NOT NULL PRIMARY KEY,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON app.public_domain_name FROM buketz_app;
ALTER TABLE app.public_domain_name ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION app.public_domain_names() RETURNS SETOF text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT n.hostname FROM app.public_domain_name n
$$;

-- As the share itself: only a person who manages the place. The subquery is subject to its policies.
ALTER TABLE app.public_domain ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_domain_select ON app.public_domain FOR SELECT
  USING (share_id IN (SELECT s.id FROM app.public_share s));
CREATE POLICY public_domain_insert ON app.public_domain FOR INSERT
  WITH CHECK (share_id IN (SELECT s.id FROM app.public_share s
                            WHERE s.page_id IS NULL AND app.has_place_permission(s.place_id, 'project.manage')));
CREATE POLICY public_domain_delete ON app.public_domain FOR DELETE
  USING (share_id IN (SELECT s.id FROM app.public_share s
                       WHERE app.has_place_permission(s.place_id, 'project.manage')));

-- The link that a domain serves, as long as the domain is confirmed and the share opens anything.
CREATE FUNCTION app.read_public_domain(host text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.token
    FROM app.public_domain d
    JOIN app.public_share s ON s.id = d.share_id AND s.page_id IS NULL
   CROSS JOIN LATERAL app.open_public_share(s.token) o
   WHERE d.hostname = host AND d.verified_at IS NOT NULL
     AND (d.lost_at IS NULL OR d.lost_at > now() - interval '7 days')
$$;

-- Whether another share holds the domain. Not which one. Only for a person.
CREATE FUNCTION app.is_public_domain_taken(host text, own_share uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_account() IS NOT NULL AND app.acting_token() IS NULL AND EXISTS (
    SELECT 1 FROM app.public_domain d
     WHERE d.hostname = host AND d.verified_at IS NOT NULL AND d.share_id IS DISTINCT FROM own_share)
$$;

-- Telling those who manage the teamspace -----------------------------------------------------------------------

ALTER TABLE app.notification
  ADD COLUMN public_domain_id uuid REFERENCES app.public_domain (id) ON DELETE CASCADE,
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion',
                    'domain_lost', 'domain_ended']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_public_domain_check CHECK (
    (public_domain_id IS NOT NULL) = (event IN ('domain_lost', 'domain_ended')));
CREATE INDEX notification_public_domain_id_idx ON app.notification (public_domain_id)
  WHERE public_domain_id IS NOT NULL;

CREATE POLICY notification_public_domain_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND public_domain_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.public_domain d WHERE d.id = public_domain_id OFFSET 0));
CREATE POLICY notification_public_domain_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND public_domain_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.public_domain d WHERE d.id = public_domain_id OFFSET 0));

-- Nobody turns these two off.
ALTER TABLE app.notification_setting
  DROP CONSTRAINT notification_setting_choice_check,
  ADD CONSTRAINT notification_setting_choice_check CHECK (
    event NOT IN ('inspection', 'inspection_rule', 'area_deletion', 'domain_lost', 'domain_ended'));

-- In the app, and a job per person that sends the mail: a mail that fails is sent again to that person alone.
CREATE FUNCTION app.tell_of_public_domain(domain uuid, what text) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH manager AS (
    SELECT m.user_id, d.workspace_id
      FROM app.public_domain d
      JOIN app.public_share s ON s.id = d.share_id
      JOIN app.workspace_member m ON m.workspace_id = d.workspace_id
      JOIN app.auth_user u ON u.id = m.user_id AND u.deleted_at IS NULL AND u.locked_at IS NULL
     WHERE d.id = domain AND app.account_has_place_permission(m.user_id, s.place_id, 'project.manage')
  ), told AS (
    INSERT INTO app.notification (account_id, event, events, workspace_id, public_domain_id)
    SELECT m.user_id, what, ARRAY[what], m.workspace_id, domain FROM manager m
  )
  INSERT INTO app.job (type, key, payload)
  SELECT 'domains.mail', concat(domain, ':', what, ':', m.user_id),
         jsonb_build_object('domainId', domain, 'event', what, 'accountId', m.user_id)
    FROM manager m
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL DO NOTHING
$$;

-- What the check of the record found -----------------------------------------------------------------------------

-- Ends what has been missing for seven days, which frees the domain.
CREATE FUNCTION app.release_public_domain(domain uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.public_domain d SET verified_at = NULL
   WHERE d.id = domain AND d.verified_at IS NOT NULL AND d.lost_at <= now() - interval '7 days';
  IF FOUND THEN
    PERFORM app.tell_of_public_domain(domain, 'domain_ended');
  END IF;
END;
$$;

-- For the worker, and for a person who manages the place and has it checked now. host and value are what was
-- looked up: nothing changes when the entry is another one by now. A lookup without an answer is not noted here.
CREATE FUNCTION app.note_public_domain(domain uuid, host text, value text, found_record boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  entry app.public_domain;
BEGIN
  IF app.acting_account() IS NOT NULL AND (app.acting_token() IS NOT NULL OR NOT EXISTS (
       SELECT 1 FROM app.public_domain d JOIN app.public_share s ON s.id = d.share_id
        WHERE d.id = domain AND app.has_place_permission(s.place_id, 'project.manage'))) THEN
    RAISE EXCEPTION 'only who manages the place has a domain checked' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO entry FROM app.public_domain d
   WHERE d.id = domain AND d.hostname = host AND d.proof = value FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE app.public_domain d SET checked_at = now() WHERE d.id = domain;
  IF found_record THEN
    PERFORM app.release_public_domain(d.id) FROM app.public_domain d
      WHERE d.hostname = host AND d.id <> domain AND d.verified_at IS NOT NULL;
    BEGIN
      UPDATE app.public_domain d
         SET verified_at = COALESCE(d.verified_at, now()), seen_at = now(), lost_at = NULL, loss_told = false
       WHERE d.id = domain;
      INSERT INTO app.public_domain_name (hostname) VALUES (host) ON CONFLICT (hostname) DO NOTHING;
    EXCEPTION WHEN unique_violation THEN
      -- Another share holds it.
      NULL;
    END;
    RETURN;
  END IF;
  IF entry.verified_at IS NOT NULL AND NOT entry.loss_told THEN
    UPDATE app.public_domain d SET lost_at = now(), loss_told = true WHERE d.id = domain;
    PERFORM app.tell_of_public_domain(domain, 'domain_lost');
  END IF;
  PERFORM app.release_public_domain(domain);
END;
$$;

-- For the worker: ends what is over, also while the name server gives no answer, and takes the domains that
-- are due for a check.
CREATE FUNCTION app.claim_public_domains(most integer) RETURNS TABLE (id uuid, hostname text, proof text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  PERFORM app.release_public_domain(d.id) FROM app.public_domain d
    WHERE d.verified_at IS NOT NULL AND d.lost_at <= now() - interval '7 days';
  RETURN QUERY
  UPDATE app.public_domain d SET checked_at = now()
   WHERE d.id IN (
     SELECT x.id FROM app.public_domain x
      WHERE x.checked_at IS NULL OR x.checked_at <= now() -
              CASE WHEN x.verified_at IS NOT NULL AND x.lost_at IS NULL THEN interval '1 hour'
                   ELSE interval '5 minutes' END
      ORDER BY x.checked_at NULLS FIRST LIMIT most FOR UPDATE SKIP LOCKED)
  RETURNING d.id, d.hostname, d.proof;
END;
$$;

-- What the worker mails to one person, nothing when the record is back or the person no longer manages the place.
CREATE FUNCTION app.public_domain_mail(domain uuid, account uuid)
  RETURNS TABLE (email text, hostname text, teamspace_id uuid, teamspace text, workspace_id uuid, lost_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  RETURN QUERY
  SELECT u.email::text, d.hostname, t.id, t.name::text, d.workspace_id, d.lost_at
    FROM app.public_domain d
    JOIN app.public_share s ON s.id = d.share_id
    JOIN app.teamspace t ON t.id = s.teamspace_id
    JOIN app.workspace_member m ON m.workspace_id = d.workspace_id
    JOIN app.auth_user u ON u.id = m.user_id AND u.deleted_at IS NULL AND u.locked_at IS NULL
   WHERE d.id = domain AND d.lost_at IS NOT NULL AND m.user_id = account
     AND app.account_has_place_permission(m.user_id, s.place_id, 'project.manage');
END;
$$;

REVOKE EXECUTE ON FUNCTION app.tell_of_public_domain(uuid, text), app.release_public_domain(uuid) FROM PUBLIC;
