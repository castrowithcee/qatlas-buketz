-- One preview of a foreign page per workspace and address. The pictures lie in the storage and are
-- deleted through app.file_removal, like the contents of files.
--
-- A preview is read only by members of its workspace, never by an instance admin without a
-- membership. The worker acts for no account and reaches one preview at a time, the one its
-- transaction names in buketz.link_preview, and those the cleanup is due for.

CREATE TABLE app.link_preview (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Normalized. It may hold access secrets, so it never leaves the server or reaches a log.
  url          text        NOT NULL,
  -- SHA-256 of url: an index entry cannot hold every long address.
  url_hash     text        NOT NULL CHECK (url_hash ~ '^[0-9a-f]{64}$'),
  -- The outcome shown, NULL until the first load has ended. A later load that fails leaves a
  -- ready preview as it is.
  status       text        CHECK (status IN ('ready', 'unavailable')),
  reason       text,
  -- A fetch job is waiting or running.
  pending      boolean     NOT NULL,
  title        text,
  description  text,
  site_name    text,
  image_key    text        UNIQUE,
  image_size   bigint,
  image_sha256 text,
  image_type   text,
  icon_key     text        UNIQUE,
  icon_size    bigint,
  icon_sha256  text,
  icon_type    text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  fetched_at   timestamptz,
  used_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, url_hash),
  CHECK (status IS NOT NULL OR pending),
  CHECK ((status IS NOT DISTINCT FROM 'unavailable') = (reason IS NOT NULL)),
  CHECK (num_nonnulls(image_key, image_size, image_sha256, image_type) IN (0, 4)),
  CHECK (num_nonnulls(icon_key, icon_size, icon_sha256, icon_type) IN (0, 4))
);
CREATE INDEX link_preview_used_at_idx ON app.link_preview (used_at);
CREATE INDEX link_preview_pending_idx ON app.link_preview (requested_at) WHERE pending;

-- Also for rows that disappear with their workspace.
CREATE FUNCTION app.queue_link_preview_removal() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  kept text[] := '{}';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    kept := array_remove(ARRAY[NEW.image_key, NEW.icon_key], NULL);
  END IF;
  INSERT INTO app.file_removal (storage_key, due_at)
    SELECT key, now() FROM unnest(ARRAY[OLD.image_key, OLD.icon_key]) AS key
     WHERE key IS NOT NULL AND key <> ALL (kept)
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER link_preview_removal AFTER DELETE OR UPDATE OF image_key, icon_key ON app.link_preview
  FOR EACH ROW EXECUTE FUNCTION app.queue_link_preview_removal();

ALTER TABLE app.link_preview ENABLE ROW LEVEL SECURITY;

CREATE POLICY link_preview_select ON app.link_preview FOR SELECT
  USING (app.is_workspace_member(workspace_id));
-- A member asks for a preview; its content only comes from the worker.
CREATE POLICY link_preview_insert ON app.link_preview FOR INSERT
  WITH CHECK (
    app.is_workspace_member(workspace_id)
    AND pending AND status IS NULL AND image_key IS NULL AND icon_key IS NULL
  );
-- Asking for a new load and noting the use.
CREATE POLICY link_preview_update ON app.link_preview FOR UPDATE
  USING (app.is_workspace_member(workspace_id))
  WITH CHECK (app.is_workspace_member(workspace_id));

CREATE POLICY link_preview_worker_select ON app.link_preview FOR SELECT
  USING (app.acting_account() IS NULL AND (
    id = NULLIF(current_setting('buketz.link_preview', true), '')::uuid
    OR used_at < now() - interval '90 days'
    OR (pending AND requested_at < now() - interval '1 hour')
  ));
CREATE POLICY link_preview_worker_update ON app.link_preview FOR UPDATE
  USING (app.acting_account() IS NULL
         AND id = NULLIF(current_setting('buketz.link_preview', true), '')::uuid)
  WITH CHECK (app.acting_account() IS NULL
              AND id = NULLIF(current_setting('buketz.link_preview', true), '')::uuid);
CREATE POLICY link_preview_worker_delete ON app.link_preview FOR DELETE
  USING (app.acting_account() IS NULL AND used_at < now() - interval '90 days');

-- The worker lists a content before it writes it, so that nothing stays behind if it dies.
CREATE POLICY file_removal_insert ON app.file_removal FOR INSERT
  WITH CHECK (app.acting_account() IS NULL AND due_at > now());
