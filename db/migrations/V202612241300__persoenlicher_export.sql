-- The export of a personal area with its projects: one per account and workspace, made by the worker. Its
-- archive lies in the storage under storage_key from the moment the export is ready until the row goes or
-- a new export takes its place.
--
-- Whether the account may still have it is asked anew by every operation. The reference to the membership
-- ends it with that, so also with the account and the workspace. Changing a row does not ask for the
-- membership, which would wait the other way round for somebody who ends it.
CREATE TABLE app.personal_export (
  workspace_id uuid        NOT NULL,
  account_id   uuid        NOT NULL,
  -- Another one for each export, so that a job never writes into the next one.
  id           uuid        NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  -- pending: waits for the worker or is being made. failed: the worker gave up.
  status       text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  storage_key  text        NOT NULL UNIQUE,
  size         bigint      CHECK (size >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  -- When the worker deletes the row, whatever became of the export.
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (workspace_id, account_id),
  FOREIGN KEY (workspace_id, account_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE,
  CHECK ((status = 'ready') = (size IS NOT NULL)),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX personal_export_expires_at_idx ON app.personal_export (expires_at);
-- The key of the membership has the workspace first.
CREATE INDEX personal_export_account_id_idx ON app.personal_export (account_id);

-- As for an upload: a pending export may still be written.
CREATE FUNCTION app.queue_personal_export_removal() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.file_removal (storage_key, due_at)
    VALUES (OLD.storage_key, CASE WHEN OLD.status = 'pending' THEN app.file_upload_until(now()) ELSE now() END)
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER personal_export_removal AFTER DELETE OR UPDATE OF storage_key ON app.personal_export
  FOR EACH ROW EXECUTE FUNCTION app.queue_personal_export_removal();

ALTER TABLE app.personal_export ENABLE ROW LEVEL SECURITY;

-- The account alone. A token has to reach the area. Without one the rights do not count, so that the worker
-- ends the export of an account that has lost them.
CREATE POLICY personal_export_select ON app.personal_export FOR SELECT
  USING (account_id = (SELECT app.acting_account())
         AND ((SELECT app.acting_token()) IS NULL
           OR workspace_id IN (SELECT pe.workspace_id FROM app.personal pe
                                WHERE pe.owner_id = (SELECT app.acting_account()))));
CREATE POLICY personal_export_insert ON app.personal_export FOR INSERT
  WITH CHECK (account_id = app.acting_account()
              AND EXISTS (SELECT 1 FROM app.personal pe
                           WHERE pe.workspace_id = personal_export.workspace_id AND pe.owner_id = account_id));
CREATE POLICY personal_export_update ON app.personal_export FOR UPDATE
  USING (account_id = app.acting_account())
  WITH CHECK (account_id = app.acting_account());
CREATE POLICY personal_export_delete ON app.personal_export FOR DELETE
  USING (account_id = app.acting_account());
-- The worker acts for no account when it cleans up. All it reaches are exports whose time is over.
CREATE POLICY personal_export_over_select ON app.personal_export FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL AND expires_at <= now());
CREATE POLICY personal_export_over_delete ON app.personal_export FOR DELETE
  USING (app.acting_account() IS NULL AND expires_at <= now());
