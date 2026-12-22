-- Files, their versions and the uploads that are not released yet.
--
-- An upload is pending as a row in app.file_upload and becomes a version only when its content is
-- stored completely. A pending one therefore appears in no query about files. The content lies in
-- the storage under storage_key, which never leaves the server.

CREATE TABLE app.file (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- A file belongs to exactly one place. Another kind of place gets a column of its own, a part in
  -- the check below and in the policies.
  project_id       uuid,
  name             text        NOT NULL CHECK (btrim(name) <> ''),
  -- The current one. Raised by the operation, because it has to name a version that exists.
  version          integer     NOT NULL DEFAULT 1,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  CONSTRAINT file_place_check CHECK (num_nonnulls(project_id) = 1),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
-- The order of the list, so that a page of a large project does not sort all of its files.
CREATE INDEX file_project_name_idx ON app.file (project_id, lower(left(name, 60)), id);
CREATE INDEX file_workspace_id_idx ON app.file (workspace_id);
CREATE INDEX file_created_by_idx ON app.file (created_by);
CREATE INDEX file_created_by_token_idx ON app.file (created_by_token);

CREATE TABLE app.file_version (
  file_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  number           integer     NOT NULL CHECK (number > 0),
  name             text        NOT NULL CHECK (btrim(name) <> ''),
  -- Determined by the server from the content.
  content_type     text        NOT NULL CHECK (content_type <> ''),
  size             bigint      NOT NULL CHECK (size >= 0),
  sha256           text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key      text        NOT NULL UNIQUE,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file_id, number),
  FOREIGN KEY (file_id, workspace_id) REFERENCES app.file (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX file_version_created_by_idx ON app.file_version (created_by);
CREATE INDEX file_version_created_by_token_idx ON app.file_version (created_by_token);

-- Deferred, because each of the two rows refers to the other.
ALTER TABLE app.file ADD FOREIGN KEY (id, version)
  REFERENCES app.file_version (file_id, number) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE app.file_upload (
  storage_key      text        NOT NULL PRIMARY KEY,
  workspace_id     uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  project_id       uuid,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT file_upload_place_check CHECK (num_nonnulls(project_id) = 1),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX file_upload_created_at_idx ON app.file_upload (created_at);
CREATE INDEX file_upload_workspace_id_idx ON app.file_upload (workspace_id);
CREATE INDEX file_upload_project_id_idx ON app.file_upload (project_id);
CREATE INDEX file_upload_created_by_idx ON app.file_upload (created_by);
CREATE INDEX file_upload_created_by_token_idx ON app.file_upload (created_by_token);

-- Contents that nothing refers to any more and that the worker deletes from the storage. Without
-- workspace and foreign keys on purpose: an entry outlives the project or workspace it came from.
CREATE TABLE app.file_removal (
  storage_key text        NOT NULL PRIMARY KEY,
  due_at      timestamptz NOT NULL
);
CREATE INDEX file_removal_due_at_idx ON app.file_removal (due_at);

-- When no upload can still be writing. Far above the five minutes that the HTTP server gives a
-- request to arrive.
CREATE FUNCTION app.file_upload_until(started timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT started + interval '24 hours' $$;

-- Triggers, because rows also disappear by cascade with their project or workspace. An upload may
-- still be writing then, so its content is due only when that is over.
CREATE FUNCTION app.queue_file_removal() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'file_version' THEN
    INSERT INTO app.file_removal (storage_key, due_at) VALUES (OLD.storage_key, now())
      ON CONFLICT DO NOTHING;
  -- A released upload is deleted too, after its version was added.
  ELSIF NOT EXISTS (SELECT 1 FROM app.file_version WHERE storage_key = OLD.storage_key) THEN
    INSERT INTO app.file_removal (storage_key, due_at)
      VALUES (OLD.storage_key, app.file_upload_until(OLD.created_at))
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER file_version_removal AFTER DELETE ON app.file_version
  FOR EACH ROW EXECUTE FUNCTION app.queue_file_removal();
CREATE TRIGGER file_upload_removal AFTER DELETE ON app.file_upload
  FOR EACH ROW EXECUTE FUNCTION app.queue_file_removal();

ALTER TABLE app.file ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.file_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.file_upload ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.file_removal ENABLE ROW LEVEL SECURITY;

CREATE POLICY file_select ON app.file FOR SELECT
  USING (app.has_project_permission(project_id, 'project.view'));
CREATE POLICY file_insert ON app.file FOR INSERT
  WITH CHECK (
    app.has_project_permission(project_id, 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
CREATE POLICY file_update ON app.file FOR UPDATE
  USING (app.has_project_permission(project_id, 'project.edit'))
  WITH CHECK (app.has_project_permission(project_id, 'project.edit'));

-- The subselects are subject to the policies of app.file and app.file_upload. Earlier versions are
-- history, which only those see who may edit. No update and no delete policy.
CREATE POLICY file_version_select ON app.file_version FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = file_id
       AND (f.version = number OR app.has_project_permission(f.project_id, 'project.edit'))
  ));
-- Only from a pending upload of whoever acts, so nobody can refer to the content of others.
CREATE POLICY file_version_insert ON app.file_version FOR INSERT
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.file f
                 WHERE f.id = file_id AND app.has_project_permission(f.project_id, 'project.edit'))
    AND EXISTS (SELECT 1 FROM app.file_upload u WHERE u.storage_key = file_version.storage_key)
  );

CREATE POLICY file_upload_insert ON app.file_upload FOR INSERT
  WITH CHECK (
    app.has_project_permission(project_id, 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
-- Without asking for the permission: whoever lost it meanwhile still takes the upload back.
CREATE POLICY file_upload_select ON app.file_upload FOR SELECT
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token());
CREATE POLICY file_upload_delete ON app.file_upload FOR DELETE
  USING (created_by = app.acting_account()
         AND created_by_token IS NOT DISTINCT FROM app.acting_token());
-- The worker acts for no account. All it reaches are uploads whose time is over.
CREATE POLICY file_upload_expired_select ON app.file_upload FOR SELECT
  USING (app.acting_account() IS NULL AND app.file_upload_until(created_at) <= now());
CREATE POLICY file_upload_expired_delete ON app.file_upload FOR DELETE
  USING (app.acting_account() IS NULL AND app.file_upload_until(created_at) <= now());

-- Never for an account. Entries arise through the triggers only.
CREATE POLICY file_removal_select ON app.file_removal FOR SELECT
  USING (app.acting_account() IS NULL);
CREATE POLICY file_removal_delete ON app.file_removal FOR DELETE
  USING (app.acting_account() IS NULL);
