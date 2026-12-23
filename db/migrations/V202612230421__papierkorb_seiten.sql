-- The trash for pages. A deleted page keeps everything that belongs to it for 30 days and is hidden
-- on every way except the trash: the select policy of app.page excludes it, and the policies of
-- its tables ask app.page. Then the worker deletes it for good, and the foreign keys take content,
-- log and versions with it. Files stay, no page gives access to one.

ALTER TABLE app.page
  ADD COLUMN deleted_at         timestamptz,
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  -- The page whose deletion took this one along.
  ADD COLUMN deleted_with       uuid,
  -- The parent of a page that came back alone while the parent was in the trash. It stands at the
  -- top meanwhile and returns below it with the parent.
  ADD COLUMN restore_parent_id  uuid,
  ADD CONSTRAINT page_deletion_check CHECK (
    deleted_at IS NOT NULL
    OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name, deleted_with) = 0);
CREATE INDEX page_trash_idx ON app.page (place_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX page_deleted_at_idx ON app.page (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX page_deleted_by_idx ON app.page (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX page_deleted_by_token_idx ON app.page (deleted_by_token) WHERE deleted_by_token IS NOT NULL;
CREATE INDEX page_restore_parent_idx ON app.page (restore_parent_id) WHERE restore_parent_id IS NOT NULL;

-- Who deleted the page, like app.stamp_task_deletion. Definer for the same reason.
CREATE FUNCTION app.stamp_page_deletion() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.deleted_at IS NULL THEN
    NEW.deleted_by := NULL;
    NEW.deleted_by_token := NULL;
    NEW.deleted_token_name := NULL;
  ELSE
    NEW.deleted_by := app.acting_account();
    NEW.deleted_by_token := app.acting_token();
    NEW.deleted_token_name := (
      SELECT name FROM app.api_token
       WHERE id = NEW.deleted_by_token AND user_id = NEW.deleted_by
    );
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER page_deletion BEFORE UPDATE ON app.page
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.stamp_page_deletion();

-- Whoever puts a page elsewhere decides where it belongs from now on.
CREATE FUNCTION app.forget_page_parent() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.restore_parent_id IS NOT DISTINCT FROM OLD.restore_parent_id
     AND (NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.place_id <> OLD.place_id) THEN
    NEW.restore_parent_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER page_forget_parent BEFORE UPDATE OF parent_id, place_id ON app.page
  FOR EACH ROW EXECUTE FUNCTION app.forget_page_parent();

ALTER POLICY page_select ON app.page
  USING (deleted_at IS NULL AND place_id IN (SELECT app.places_with_permission('project.view')));

-- Only inside withTrash of src/lib/pages/trash.ts, which sets buketz.page_trash. Otherwise deleted
-- pages would show up in every query of an editor that does not exclude them itself. Updating
-- them needs page_update as well.
CREATE POLICY page_trash_select ON app.page FOR SELECT
  USING (
    (SELECT current_setting('buketz.page_trash', true)) = 'on'
    AND app.trash_until(deleted_at) > now()
    AND place_id IN (SELECT app.places_with_permission('project.edit'))
  );

-- The worker acts for no account. All it reaches are pages whose time in the trash is over.
CREATE POLICY page_expired_select ON app.page FOR SELECT
  USING (app.acting_account() IS NULL AND app.trash_until(deleted_at) <= now());
CREATE POLICY page_expired_delete ON app.page FOR DELETE
  USING (app.acting_account() IS NULL AND app.trash_until(deleted_at) <= now());

-- A page in the trash stays where it is when its parent goes to another place: it leaves the parent
-- instead of following it to readers it never had. Call it before the pages change their place,
-- with all of those that do. Definer: also pages whose time in the trash is over, which nobody sees.
CREATE FUNCTION app.detach_trashed_subpages(moving uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.page c SET parent_id = NULL
    FROM app.page p
   WHERE p.id = ANY (moving) AND c.parent_id = p.id AND c.deleted_at IS NOT NULL
     AND c.id <> ALL (moving)
     AND app.has_place_permission(p.place_id, 'project.edit')
$$;

-- For the worker before it deletes a page for good: nothing below it goes with it.
CREATE FUNCTION app.detach_expired_subpages(page uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.page c SET parent_id = NULL
    FROM app.page p
   WHERE p.id = page AND c.parent_id = p.id
     AND app.acting_account() IS NULL AND app.trash_until(p.deleted_at) <= now()
$$;

-- As before, but the change of the content of a deleted page is told to nobody.
CREATE OR REPLACE FUNCTION app.record_page_change(page uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Locked before the head of the sequence, so that it does not move in between.
  SELECT p.workspace_id, p.place_id, p.version INTO found_page
    FROM app.page p WHERE p.id = page AND p.deleted_at IS NULL FOR SHARE;
  IF FOUND THEN
    PERFORM app.append_change(found_page.workspace_id, found_page.place_id, 'page', page,
      'upsert', found_page.version, NULL);
  END IF;
END;
$$;
