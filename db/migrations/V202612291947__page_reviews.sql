-- When a page is to be checked again and by whom. It belongs to the page and stays with it, but is no version
-- of it. Without a day nobody is to check it. The row stays then, so that its version goes on counting.

CREATE TABLE app.page_review (
  page_id        uuid     PRIMARY KEY,
  workspace_id   uuid     NOT NULL,
  -- The period that begins anew with each check, null for a day that somebody named.
  days           smallint CHECK (days IN (7, 14, 30, 90)),
  -- The day from which it runs, in the time zone of the responsible person like due_on.
  since          date,
  due_on         date,
  responsible_id uuid     REFERENCES app.auth_user (id) ON DELETE SET NULL,
  version        integer  NOT NULL DEFAULT 0,
  told_soon      boolean  NOT NULL DEFAULT false,
  told_due       boolean  NOT NULL DEFAULT false,
  CONSTRAINT page_review_page_fkey FOREIGN KEY (page_id, workspace_id)
    REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT page_review_day_check CHECK (
    (due_on IS NULL) = (since IS NULL) AND (due_on IS NOT NULL OR num_nonnulls(days, responsible_id) = 0))
);
CREATE INDEX page_review_due_on_idx ON app.page_review (due_on) WHERE due_on IS NOT NULL AND NOT told_due;
CREATE INDEX page_review_responsible_id_idx ON app.page_review (responsible_id) WHERE responsible_id IS NOT NULL;
CREATE INDEX page_review_workspace_id_idx ON app.page_review (workspace_id);

-- For everybody who sees the place, not for those a page is shared with.
ALTER TABLE app.page_review ENABLE ROW LEVEL SECURITY;
CREATE POLICY page_review_select ON app.page_review FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_id AND p.place_id IN (SELECT app.places_with_permission('project.view'))));
CREATE POLICY page_review_insert ON app.page_review FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app.page p
                       WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));
CREATE POLICY page_review_update ON app.page_review FOR UPDATE
  USING (EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));
REVOKE ALL ON app.page_review FROM buketz_app;
GRANT SELECT, INSERT (page_id, workspace_id), UPDATE (days, since, due_on, responsible_id)
  ON app.page_review TO buketz_app;

CREATE TRIGGER page_review_person BEFORE INSERT OR UPDATE OF responsible_id ON app.page_review
  FOR EACH ROW WHEN (NEW.responsible_id IS NOT NULL)
  EXECUTE FUNCTION app.refuse_agent_account('responsible_id');
-- Like labels, see app.page_label.
CREATE TRIGGER page_review_editors AFTER INSERT OR UPDATE ON app.page_review
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER page_review_locked AFTER INSERT OR UPDATE ON app.page_review
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_page_unlocked();

-- The day it is for the account, and whether it sees the page where that lies. A share of the page is not enough:
-- no notification reaches the account that way.
CREATE FUNCTION app.page_reviewer(of_page uuid, account uuid, moment timestamptz DEFAULT now(),
                                  OUT today date, OUT sees boolean) RETURNS record
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (moment AT TIME ZONE app.zone_or_default(
           (SELECT z.time_zone FROM app.account_time_zone z WHERE z.account_id = account)))::date,
         EXISTS (SELECT 1 FROM app.auth_user u JOIN app.page p ON p.id = of_page
                  WHERE u.id = account AND NOT u.is_agent AND u.locked_at IS NULL AND u.deleted_at IS NULL
                    AND app.account_has_place_permission(u.id, p.place_id, 'project.view'))
$$;
REVOKE EXECUTE ON FUNCTION app.page_reviewer(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.page_reviewer(uuid, uuid, timestamptz) TO buketz_app;

-- Another day and another person are told of anew. An import tells nothing of what is due already, see muteWebhooks.
CREATE FUNCTION app.note_page_review_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_quiet CONSTANT boolean := current_setting('buketz.webhooks', true) IS NOT DISTINCT FROM 'off';
  today    date;
BEGIN
  NEW.version := OLD.version + 1;
  IF NEW.due_on IS DISTINCT FROM OLD.due_on
     OR (NEW.responsible_id IS DISTINCT FROM OLD.responsible_id AND NEW.responsible_id IS NOT NULL) THEN
    today := (app.page_reviewer(NEW.page_id, NEW.responsible_id)).today;
    NEW.told_soon := is_quiet AND COALESCE(NEW.due_on - 7 <= today, false);
    NEW.told_due := is_quiet AND COALESCE(NEW.due_on <= today, false);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.note_page_review_change() FROM PUBLIC;
CREATE TRIGGER page_review_change BEFORE UPDATE ON app.page_review
  FOR EACH ROW WHEN ((OLD.days, OLD.since, OLD.due_on, OLD.responsible_id)
                     IS DISTINCT FROM (NEW.days, NEW.since, NEW.due_on, NEW.responsible_id))
  EXECUTE FUNCTION app.note_page_review_change();

-- The notification -------------------------------------------------------------------------------------------

-- Apart from page_id, so that it never joins one about changes of the page. review_due_on: the day that was told,
-- which the page may have left meanwhile. review_stands_in: it went to whoever manages the place, because the
-- responsible person does not see the page.
ALTER TABLE app.notification
  ADD COLUMN review_page_id   uuid REFERENCES app.page (id) ON DELETE CASCADE,
  ADD COLUMN review_due_on    date,
  ADD COLUMN review_kind      text CHECK (review_kind IN ('soon', 'due')),
  ADD COLUMN review_stands_in boolean,
  DROP CONSTRAINT notification_object_check,
  ADD CONSTRAINT notification_object_check
    CHECK (num_nonnulls(task_id, page_id, project_id, workspace_id, base_entry_id, api_token_id, review_page_id) = 1),
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion',
                    'domain_lost', 'domain_ended', 'workspace_deleted', 'workspace_restored', 'app_limit',
                    'mass_action', 'token_expiry', 'agent_unattended', 'page_review']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_page_review_check CHECK (
    num_nonnulls(review_page_id, review_due_on, review_kind, review_stands_in)
      = CASE WHEN event = 'page_review' THEN 4 ELSE 0 END);
-- Nobody is told twice of the same day, whoever was responsible in between.
CREATE UNIQUE INDEX notification_page_review_idx
  ON app.notification (review_page_id, account_id, review_due_on, review_kind) WHERE review_page_id IS NOT NULL;

CREATE POLICY notification_page_review_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND review_page_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = review_page_id AND p.deleted_at IS NULL OFFSET 0));
CREATE POLICY notification_page_review_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND review_page_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = review_page_id AND p.deleted_at IS NULL OFFSET 0));

-- As before, and for a page that is to be checked again.
CREATE OR REPLACE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  RETURNS record
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near', 'automation', 'inspection',
                       'workspace_deleted', 'workspace_restored', 'mass_action', 'token_expiry', 'page_review')
$$;

-- On the day itself, and a week before when it lies more than 14 days ahead of the one it was set on, each from 8
-- o'clock in the time zone of the responsible person. What was missed is told later, but not the week before once
-- the day has come. Where the person does not see the page, whoever manages the place is told. Without anybody it
-- waits, and so it does in an archived place and in the trash. Muted by the person, it counts as told.
CREATE FUNCTION app.tell_page_reviews(moment timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  due        record;
  is_seen    boolean;
  recipients uuid[];
BEGIN
  PERFORM app.only_for_worker();
  FOR due IN
    SELECT r.page_id, r.due_on, r.responsible_id, p.place_id, p.workspace_id, k.kind
      FROM app.page_review r
      JOIN app.page p ON p.id = r.page_id AND p.deleted_at IS NULL
      LEFT JOIN app.account_time_zone z ON z.account_id = r.responsible_id
     CROSS JOIN LATERAL (SELECT moment AT TIME ZONE app.zone_or_default(z.time_zone) - time '08:00') l (there)
     CROSS JOIN LATERAL (
       SELECT CASE WHEN l.there >= r.due_on THEN 'due'
                   WHEN NOT r.told_soon AND r.due_on - r.since > 14 AND l.there >= r.due_on - 7 THEN 'soon' END
     ) k (kind)
     -- Only narrows by the index, wider than any time zone needs.
     WHERE r.due_on <= (moment AT TIME ZONE 'UTC')::date + 9 AND NOT r.told_due AND k.kind IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM app.project x WHERE x.id = p.place_id AND x.archived_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = p.place_id AND x.archived_at IS NOT NULL)
     -- The same order in every call, so that two of them cannot deadlock.
     ORDER BY r.page_id
  LOOP
    is_seen := (app.page_reviewer(due.page_id, due.responsible_id, moment)).sees;
    recipients := CASE WHEN is_seen THEN ARRAY[due.responsible_id] ELSE ARRAY(
      SELECT m.user_id FROM app.workspace_member m
        JOIN app.auth_user u ON u.id = m.user_id AND NOT u.is_agent AND u.locked_at IS NULL AND u.deleted_at IS NULL
       WHERE m.workspace_id = due.workspace_id
         AND app.account_has_place_permission(m.user_id, due.place_id, 'project.manage')
       ORDER BY m.user_id) END;
    CONTINUE WHEN cardinality(recipients) = 0;

    -- In front of the row below, like the deletion of the page.
    PERFORM 1 FROM app.page p WHERE p.id = due.page_id AND p.deleted_at IS NULL FOR KEY SHARE;
    CONTINUE WHEN NOT FOUND;
    -- Decides between calls at the same time, and whether it is still so.
    UPDATE app.page_review r SET told_soon = true, told_due = due.kind = 'due'
     WHERE r.page_id = due.page_id AND r.due_on = due.due_on
       AND r.responsible_id IS NOT DISTINCT FROM due.responsible_id
       AND NOT r.told_due AND (due.kind = 'due' OR NOT r.told_soon);
    CONTINUE WHEN NOT FOUND;

    INSERT INTO app.notification
      (account_id, event, events, review_page_id, review_due_on, review_kind, review_stands_in, created_at)
    SELECT x.id, 'page_review', ARRAY['page_review'], due.page_id, due.due_on, due.kind, NOT is_seen, moment
      FROM unnest(recipients) x (id)
     WHERE NOT EXISTS (SELECT 1 FROM app.watch w
                        WHERE w.account_id = x.id AND w.state = 'muted'
                          AND (w.page_id = due.page_id OR w.project_id = due.place_id))
     ORDER BY x.id
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.tell_page_reviews(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tell_page_reviews(timestamptz) TO buketz_app;

-- From an archive of pages.
ALTER TABLE app.page_import_item ADD COLUMN review jsonb;
