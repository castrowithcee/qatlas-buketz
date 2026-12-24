-- What stands beside the name of a workspace, project, teamspace, base or page: an icon with a color,
-- or an image. The images lie here and not in the storage of the files, so no list of files shows them
-- and backup and deletion take them along.

CREATE TABLE app.symbol (
  -- Exactly one of the four is set, none for the workspace itself.
  project_id   uuid,
  teamspace_id uuid,
  base_id      uuid,
  page_id      uuid,
  workspace_id uuid    NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- That of the object it belongs to, so there is one at most.
  id           uuid    NOT NULL PRIMARY KEY
    GENERATED ALWAYS AS (COALESCE(project_id, teamspace_id, base_id, page_id, workspace_id)) STORED,
  -- A name of src/lib/symbols/library.json, which may lose it again.
  icon         text    CHECK (icon ~ '^[a-z0-9-]{1,60}$'),
  color        text    CHECK (color ~ '^#[0-9a-f]{6}$'),
  shows_image  boolean NOT NULL DEFAULT false,
  image_id     uuid,
  -- Waits for the virus scan, or was discarded by it.
  pending_image_id uuid,
  -- What shows_image becomes once the pending image is released.
  shows_pending    boolean NOT NULL DEFAULT false,
  -- 0: nothing was chosen yet.
  version      integer NOT NULL DEFAULT 0,
  CHECK (num_nonnulls(project_id, teamspace_id, base_id, page_id) <= 1),
  CHECK (image_id IS NOT NULL OR NOT shows_image),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (teamspace_id, workspace_id) REFERENCES app.teamspace (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX symbol_workspace_id_idx ON app.symbol (workspace_id, id);
CREATE INDEX symbol_project_id_idx ON app.symbol (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX symbol_teamspace_id_idx ON app.symbol (teamspace_id) WHERE teamspace_id IS NOT NULL;
CREATE INDEX symbol_base_id_idx ON app.symbol (base_id) WHERE base_id IS NOT NULL;
CREATE INDEX symbol_page_id_idx ON app.symbol (page_id) WHERE page_id IS NOT NULL;

-- Named one by one: a condition in front of an update takes no whole row with a generated column.
CREATE TRIGGER symbol_version BEFORE UPDATE ON app.symbol
  FOR EACH ROW WHEN (
    (OLD.icon, OLD.color, OLD.shows_image, OLD.image_id, OLD.pending_image_id, OLD.shows_pending)
    IS DISTINCT FROM
    (NEW.icon, NEW.color, NEW.shows_image, NEW.image_id, NEW.pending_image_id, NEW.shows_pending))
  EXECUTE FUNCTION app.count_version();

-- An image never changes, another one has another id. scan_state as in app.file_version.
CREATE TABLE app.symbol_image (
  id            uuid        NOT NULL PRIMARY KEY,
  symbol_id     uuid        NOT NULL REFERENCES app.symbol (id) ON DELETE CASCADE,
  content_type  text        NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  size          integer     NOT NULL,
  sha256        text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- NULL once it was discarded.
  content       bytea       CHECK (octet_length(content) BETWEEN 1 AND 262144),
  scan_state    text        NOT NULL CHECK (scan_state IN ('pending', 'clean', 'unscanned', 'blocked')),
  threat        text,
  scan_tried_at timestamptz,
  created_by    uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, symbol_id),
  CHECK ((scan_state = 'blocked') = (threat IS NOT NULL) AND (scan_state = 'blocked') = (content IS NULL))
);
CREATE INDEX symbol_image_symbol_id_idx ON app.symbol_image (symbol_id);
CREATE INDEX symbol_image_created_by_idx ON app.symbol_image (created_by);
CREATE INDEX symbol_image_pending_idx ON app.symbol_image (created_at) WHERE scan_state = 'pending';
-- They are compressed already.
ALTER TABLE app.symbol_image ALTER COLUMN content SET STORAGE EXTERNAL;

-- With the id of the symbol: never the image of another one.
ALTER TABLE app.symbol
  ADD FOREIGN KEY (image_id, id) REFERENCES app.symbol_image (id, symbol_id),
  ADD FOREIGN KEY (pending_image_id, id) REFERENCES app.symbol_image (id, symbol_id);

-- Definer: also images that the acting account does not see, those of others that are pending.
CREATE FUNCTION app.drop_unused_symbol_images() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.symbol_image i
   WHERE i.symbol_id = NEW.id AND i.id IS DISTINCT FROM NEW.image_id
     AND i.id IS DISTINCT FROM NEW.pending_image_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER symbol_unused_images AFTER UPDATE ON app.symbol
  FOR EACH ROW WHEN (OLD.image_id IS DISTINCT FROM NEW.image_id
                  OR OLD.pending_image_id IS DISTINCT FROM NEW.pending_image_id)
  EXECUTE FUNCTION app.drop_unused_symbol_images();

-- Whoever renames the object chooses its symbol. Not a definer: the policies of app.page apply.
CREATE FUNCTION app.can_choose_symbol(ws uuid, project uuid, teamspace uuid, base uuid, page uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN page IS NOT NULL THEN EXISTS (
      SELECT 1 FROM app.page p WHERE p.id = page AND app.has_place_permission(p.place_id, 'project.edit'))
    WHEN COALESCE(project, teamspace, base) IS NOT NULL
      THEN app.has_place_permission(COALESCE(project, teamspace, base), 'project.manage')
    ELSE app.has_workspace_permission(ws, 'places.manage') AND app.acting_token() IS NULL END
$$;

-- A symbol is as visible as its object: the subselects are subject to the policies of their tables.
-- That of a workspace only for its members, an instance admin sees no more than its name.
ALTER TABLE app.symbol ENABLE ROW LEVEL SECURITY;
CREATE POLICY symbol_select ON app.symbol FOR SELECT
  USING (CASE
    WHEN page_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.page x WHERE x.id = page_id)
    WHEN project_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.project x WHERE x.id = project_id)
    WHEN teamspace_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = teamspace_id)
    WHEN base_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.base x WHERE x.id = base_id)
    ELSE app.is_workspace_member(workspace_id) END);
CREATE POLICY symbol_insert ON app.symbol FOR INSERT
  WITH CHECK (app.can_choose_symbol(workspace_id, project_id, teamspace_id, base_id, page_id));
CREATE POLICY symbol_update ON app.symbol FOR UPDATE
  USING (app.can_choose_symbol(workspace_id, project_id, teamspace_id, base_id, page_id))
  WITH CHECK (app.can_choose_symbol(workspace_id, project_id, teamspace_id, base_id, page_id));
REVOKE UPDATE, DELETE ON app.symbol FROM buketz_app;
GRANT UPDATE (icon, color, shows_image, image_id, pending_image_id, shows_pending)
  ON app.symbol TO buketz_app;

-- Until it is released, an image exists only for whoever sent it.
ALTER TABLE app.symbol_image ENABLE ROW LEVEL SECURITY;
CREATE POLICY symbol_image_select ON app.symbol_image FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM app.symbol s
     WHERE s.id = symbol_id
       AND CASE WHEN scan_state IN ('clean', 'unscanned') THEN s.image_id = symbol_image.id
                ELSE s.pending_image_id = symbol_image.id
                 AND symbol_image.created_by = (SELECT app.acting_account()) END));
CREATE POLICY symbol_image_insert ON app.symbol_image FOR INSERT
  WITH CHECK (
    scan_state IN ('pending', 'unscanned')
    AND created_by = app.acting_account()
    AND EXISTS (
      SELECT 1 FROM app.symbol s
       WHERE s.id = symbol_id
         AND app.can_choose_symbol(s.workspace_id, s.project_id, s.teamspace_id, s.base_id, s.page_id)));
REVOKE UPDATE, DELETE ON app.symbol_image FROM buketz_app;

-- What the worker needs to scan an image. It acts for no account.
CREATE FUNCTION app.symbol_image_to_scan(image uuid) RETURNS bytea
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT i.content FROM app.symbol_image i
   WHERE i.id = image AND i.scan_state = 'pending' AND app.acting_account() IS NULL
$$;

-- The result of the scan, or 'unscanned' for what still waits after the scan was turned off. A later
-- choice stays: shows_pending holds what was wanted last. Nothing happens for an image that was
-- replaced or removed meanwhile.
CREATE FUNCTION app.record_symbol_scan(image uuid, result text, found_threat text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  sender uuid;
  s app.symbol;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records a scan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.* INTO s FROM app.symbol x JOIN app.symbol_image i ON i.symbol_id = x.id WHERE i.id = image;
  -- From the outside in, like the deletion of a workspace and like a change of the symbol.
  PERFORM 1 FROM app.workspace x WHERE x.id = s.workspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.project x WHERE x.id = s.project_id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace x WHERE x.id = s.teamspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.base x WHERE x.id = s.base_id FOR KEY SHARE;
  PERFORM 1 FROM app.page x WHERE x.id = s.page_id FOR KEY SHARE;
  SELECT x.* INTO s FROM app.symbol x WHERE x.id = s.id AND x.pending_image_id = image FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE app.symbol_image i
     SET scan_state = result, threat = found_threat,
         content = CASE WHEN result <> 'blocked' THEN i.content END
   WHERE i.id = image AND i.scan_state = 'pending'
  RETURNING i.created_by INTO sender;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF result = 'blocked' THEN
    INSERT INTO app.file_finding (workspace_id, account_id, threat)
      VALUES (s.workspace_id, sender, found_threat);
    RETURN;
  END IF;
  UPDATE app.symbol x
     SET image_id = image, pending_image_id = NULL, shows_image = x.shows_pending, shows_pending = false
   WHERE x.id = s.id
  RETURNING x.* INTO s;
  -- The sequence of the workspace at last, nothing waits for a lock from here on.
  PERFORM app.append_change(s.workspace_id,
    COALESCE(s.project_id, s.teamspace_id, s.base_id, (SELECT p.place_id FROM app.page p WHERE p.id = s.page_id)),
    'symbol', s.id, 'upsert', s.version, NULL);
END;
$$;

-- As app.requeue_pending_scans does for files. The payload is that of src/lib/symbols/scan.ts.
CREATE FUNCTION app.requeue_symbol_scans(batch integer) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH due AS MATERIALIZED (
    SELECT i.id FROM app.symbol_image i
     WHERE i.scan_state = 'pending' AND app.acting_account() IS NULL
       AND (i.scan_tried_at IS NULL OR i.scan_tried_at < clock_timestamp() - interval '10 minutes')
       AND NOT EXISTS (
         SELECT 1 FROM app.job j
          WHERE j.type = 'symbols.scan' AND j.status IN ('queued', 'running')
            AND j.payload ->> 'imageId' = i.id::text)
     ORDER BY i.created_at
     LIMIT batch
     FOR NO KEY UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE app.symbol_image i SET scan_tried_at = clock_timestamp() FROM due WHERE i.id = due.id
    RETURNING i.id
  )
  INSERT INTO app.job (type, payload)
    SELECT 'symbols.scan', jsonb_build_object('imageId', id) FROM taken
$$;

-- An archive of pages carries the symbols of its pages: icon, color, showsImage and the path of the
-- image in app.page_import_content.
ALTER TABLE app.page_import_item ADD COLUMN symbol jsonb;
