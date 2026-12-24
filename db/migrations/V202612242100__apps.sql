-- Apps: interfaces of their own over the tables of a base, see src/lib/apps. Building one is the right of whoever
-- manages the base. Everybody else who sees the base learns only of what is published, through the view
-- app.published_base_app: no draft, no unpublished app, no former version, and nothing that is held back from them.

CREATE TABLE app.base_app (
  id                 uuid        NOT NULL PRIMARY KEY,
  workspace_id       uuid        NOT NULL,
  base_id            uuid        NOT NULL,
  name               text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  description        text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  -- As in app.symbol. Not there, because its rows tell every reader how often they were changed.
  icon               text        CHECK (icon ~ '^[a-z0-9-]{1,60}$'),
  color              text        CHECK (color ~ '^#[0-9a-f]{6}$'),
  position           numeric     NOT NULL,
  -- Of what is in this table. The draft has its own.
  version            integer     NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token   uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  updated_by_token   uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  -- With the names that app.stamp_page_deletion fills.
  deleted_at         timestamptz,
  deleted_by         uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  deleted_by_token   uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  deleted_token_name text,
  UNIQUE (id, base_id, workspace_id),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT base_app_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name) = 0)
);
CREATE INDEX base_app_order_idx ON app.base_app (base_id, position, id);
CREATE INDEX base_app_trash_idx ON app.base_app (base_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX base_app_created_by_idx ON app.base_app (created_by);
CREATE INDEX base_app_created_by_token_idx ON app.base_app (created_by_token);
CREATE INDEX base_app_updated_by_idx ON app.base_app (updated_by);
CREATE INDEX base_app_updated_by_token_idx ON app.base_app (updated_by_token);
CREATE INDEX base_app_deleted_by_idx ON app.base_app (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX base_app_deleted_by_token_idx ON app.base_app (deleted_by_token) WHERE deleted_by_token IS NOT NULL;

-- What is being built, one row per app. The document is in the form of src/lib/apps/format, in the version it names.
CREATE TABLE app.base_app_draft (
  -- That of the app.
  id               uuid        NOT NULL PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  base_id          uuid        NOT NULL,
  document         jsonb       NOT NULL
                   CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 1000000),
  version          integer     NOT NULL DEFAULT 1,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  updated_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  FOREIGN KEY (id, base_id, workspace_id) REFERENCES app.base_app (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_app_draft_updated_by_idx ON app.base_app_draft (updated_by);
CREATE INDEX base_app_draft_updated_by_token_idx ON app.base_app_draft (updated_by_token);

-- What was published, never changed afterwards. The highest number is the one in use.
CREATE TABLE app.base_app_version (
  app_id           uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  base_id          uuid        NOT NULL,
  number           integer     NOT NULL CHECK (number > 0),
  document         jsonb       NOT NULL
                   CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 1000000),
  -- The views it names as they were, by their id: whoever only edits the base may change them.
  views            jsonb       NOT NULL
                   CHECK (jsonb_typeof(views) = 'object' AND octet_length(views::text) <= 10000000),
  -- Both once more as {app, views} for those who do not manage the base.
  shown            jsonb       NOT NULL,
  -- Since when that has been the same: another number alone would tell of a change that is hidden from them.
  shown_since      timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name       text,
  PRIMARY KEY (app_id, number),
  FOREIGN KEY (app_id, base_id, workspace_id) REFERENCES app.base_app (id, base_id, workspace_id) ON DELETE CASCADE,
  -- What limits who sees something, fixed values of a form and conditions are not for them.
  CONSTRAINT base_app_version_shown_check CHECK (
    NOT jsonb_path_exists(shown, '$.app.pages[*].visibleTo')
    AND NOT jsonb_path_exists(shown, '$.app.pages[*].blocks[*].visibleTo')
    AND NOT jsonb_path_exists(shown, '$.app.pages[*].blocks[*].presets')
    AND NOT jsonb_path_exists(shown, '$.app.pages[*].blocks[*].filter')
    AND NOT jsonb_path_exists(shown, '$.views.*.options.filter.conditions[*]'))
);
CREATE INDEX base_app_version_created_by_idx ON app.base_app_version (created_by);
CREATE INDEX base_app_version_created_by_token_idx ON app.base_app_version (created_by_token);

CREATE FUNCTION app.stamp_base_app() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := app.acting_account();
  NEW.updated_by_token := app.acting_token();
  IF TG_OP = 'UPDATE' THEN
    NEW.version := OLD.version + 1;
  ELSIF TG_TABLE_NAME = 'base_app' THEN
    NEW.created_by := NEW.updated_by;
    NEW.created_by_token := NEW.updated_by_token;
  END IF;
  RETURN NEW;
END;
$$;
-- The conditions keep out what the end of an account or a token changes.
CREATE TRIGGER base_app_added BEFORE INSERT ON app.base_app
  FOR EACH ROW EXECUTE FUNCTION app.stamp_base_app();
CREATE TRIGGER base_app_changed BEFORE UPDATE ON app.base_app
  FOR EACH ROW WHEN (
    (OLD.name, OLD.description, OLD.icon, OLD.color, OLD.position, OLD.deleted_at)
    IS DISTINCT FROM (NEW.name, NEW.description, NEW.icon, NEW.color, NEW.position, NEW.deleted_at))
  EXECUTE FUNCTION app.stamp_base_app();
CREATE TRIGGER base_app_deletion BEFORE UPDATE ON app.base_app
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION app.stamp_page_deletion();
CREATE TRIGGER base_app_draft_added BEFORE INSERT ON app.base_app_draft
  FOR EACH ROW EXECUTE FUNCTION app.stamp_base_app();
CREATE TRIGGER base_app_draft_changed BEFORE UPDATE ON app.base_app_draft
  FOR EACH ROW WHEN (OLD.document IS DISTINCT FROM NEW.document) EXECUTE FUNCTION app.stamp_base_app();
CREATE TRIGGER base_app_version_actor BEFORE INSERT ON app.base_app_version
  FOR EACH ROW EXECUTE FUNCTION app.stamp_actor();

-- An app never changes its base, and nobody changes what was published.
REVOKE UPDATE ON app.base_app, app.base_app_draft FROM buketz_app;
GRANT UPDATE (name, description, icon, color, position, deleted_at) ON app.base_app TO buketz_app;
GRANT UPDATE (document) ON app.base_app_draft TO buketz_app;
REVOKE UPDATE, DELETE ON app.base_app_version FROM buketz_app;

-- Whether the acting account may build apps over the base now. An archived one is only read.
CREATE FUNCTION app.may_build_apps(place uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_place_permission(place, 'project.manage')
     AND EXISTS (SELECT 1 FROM app.base b WHERE b.id = place AND b.archived_at IS NULL)
$$;

ALTER TABLE app.base_app ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_app_draft ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_app_version ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_app_select ON app.base_app FOR SELECT
  USING (deleted_at IS NULL AND base_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY base_app_insert ON app.base_app FOR INSERT
  WITH CHECK (app.may_build_apps(base_id) AND deleted_at IS NULL);
CREATE POLICY base_app_update ON app.base_app FOR UPDATE
  USING (app.may_build_apps(base_id));
-- Draft and versions are there for whoever sees the app itself.
CREATE POLICY base_app_draft_select ON app.base_app_draft FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.base_app a WHERE a.id = base_app_draft.id));
CREATE POLICY base_app_draft_insert ON app.base_app_draft FOR INSERT
  WITH CHECK (app.may_build_apps(base_id));
CREATE POLICY base_app_draft_update ON app.base_app_draft FOR UPDATE
  USING (app.may_build_apps(base_id));
CREATE POLICY base_app_version_select ON app.base_app_version FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.base_app a WHERE a.id = base_app_version.app_id));
CREATE POLICY base_app_version_insert ON app.base_app_version FOR INSERT
  WITH CHECK (app.may_build_apps(base_id));

-- The published apps for everybody who sees their base. It belongs to the owner of the tables, whose policies hide
-- them from most of these, and asks for the right itself. The place among the others counts published ones only.
CREATE VIEW app.published_base_app WITH (security_barrier = true) AS
  SELECT a.id, a.workspace_id, a.base_id, a.name, a.description, a.icon, a.color,
         (row_number() OVER (PARTITION BY a.base_id ORDER BY a.position, a.id))::integer AS position,
         v.shown, v.shown_since
    FROM app.base_app a
   CROSS JOIN LATERAL (
     SELECT x.shown, x.shown_since FROM app.base_app_version x
      WHERE x.app_id = a.id ORDER BY x.number DESC LIMIT 1) v
   WHERE a.deleted_at IS NULL AND a.base_id IN (SELECT app.places_with_permission('project.view'));
REVOKE ALL ON app.published_base_app FROM buketz_app;
GRANT SELECT ON app.published_base_app TO buketz_app;

-- As before, also for apps.
CREATE OR REPLACE FUNCTION app.rename_page_deletion_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.file SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.board SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_table_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_field_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_entry_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_app SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  RETURN NULL;
END;
$$;

-- As app.rename_page_version_token.
CREATE FUNCTION app.rename_base_app_version_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_app_version SET token_name = NEW.name WHERE created_by_token = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_base_app_version_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_base_app_version_token();

-- As before. What only those who manage the base may learn of an app has a type of its own, base_app_draft: an entry
-- stays for a while and would tell of the time before the app was published.
ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN object_type = 'task' AND account_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND (kind = 'delete' OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = object_id))
      WHEN object_type = 'task_attachment' AND kind = 'upsert' THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND NOT app.is_unreached_attachment(object_id)
      WHEN object_type = 'workspace_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
      WHEN object_type = 'project_list_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
        AND (kind <> 'upsert' OR account_id IS NOT NULL
             OR object_id IN (SELECT v.id FROM app.project_list_view v WHERE v.shared))
      WHEN object_type = 'saved_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.saved_view v WHERE v.shared)
      WHEN object_type = 'base_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.base_view v WHERE v.shared)
      WHEN object_type = 'base_app_draft' THEN
        project_id IN (SELECT app.places_with_permission('project.manage'))
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      WHEN object_type = 'group' THEN
        object_id IN (SELECT app.visible_groups())
        OR app.has_workspace_permission(workspace_id, 'groups.manage')
      WHEN object_type = 'role' THEN
        object_id IN (SELECT app.visible_roles())
        OR app.has_workspace_permission(workspace_id, 'roles.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);
