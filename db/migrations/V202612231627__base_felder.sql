-- Fields, their options and the entries of the tables of a base. Reading needs project.view in the
-- base, changing fields and options project.manage. Entries are only written by functions of the
-- database, which the runtime role cannot go around.

ALTER TABLE app.base_table ADD CONSTRAINT base_table_place_key UNIQUE (id, base_id, workspace_id);

CREATE TABLE app.base_field (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  base_id       uuid        NOT NULL,
  table_id      uuid        NOT NULL,
  name          text        NOT NULL CHECK (btrim(name) <> ''),
  description   text        NOT NULL DEFAULT '',
  type          text        NOT NULL CHECK (type IN (
    'text', 'number', 'date', 'checkbox', 'single_select', 'multi_select', 'person',
    'long_text', 'url', 'email', 'created_at', 'updated_at', 'created_by', 'updated_by')),
  number_format text        CHECK (number_format IN ('plain', 'currency', 'percent')),
  currency      text        CHECK (currency ~ '^[A-Z]{3}$'),
  required      boolean     NOT NULL DEFAULT false,
  -- Checked by checkFieldValue before it is written. Null: no default.
  default_value jsonb       CHECK (jsonb_typeof(default_value) IN ('string', 'number', 'boolean', 'array')),
  position      numeric     NOT NULL,
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, table_id, base_id, workspace_id),
  CHECK ((type = 'number') = (number_format IS NOT NULL)),
  CHECK ((number_format IS NOT DISTINCT FROM 'currency') = (currency IS NOT NULL)),
  CHECK (type NOT IN ('created_at', 'updated_at', 'created_by', 'updated_by')
         OR (NOT required AND default_value IS NULL)),
  FOREIGN KEY (table_id, base_id, workspace_id)
    REFERENCES app.base_table (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_field_order_idx ON app.base_field (table_id, position, id);
CREATE TRIGGER base_field_version BEFORE UPDATE ON app.base_field
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

CREATE TABLE app.base_field_option (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  field_id     uuid        NOT NULL,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  color        text        NOT NULL CHECK (color ~ '^[a-z]+$'),
  position     numeric     NOT NULL,
  active       boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (field_id, table_id, base_id, workspace_id)
    REFERENCES app.base_field (id, table_id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_field_option_order_idx ON app.base_field_option (field_id, position, id);
CREATE TRIGGER base_field_option_version BEFORE UPDATE ON app.base_field_option
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

CREATE TABLE app.base_entry (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  -- Field id to value. An empty value is missing.
  doc          jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(doc) = 'object'),
  description  text        NOT NULL DEFAULT '',
  position     numeric     NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  -- Field id to the version that changed it last, only for fields changed since the creation.
  changed      jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(changed) = 'object'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  FOREIGN KEY (table_id, base_id, workspace_id)
    REFERENCES app.base_table (id, base_id, workspace_id) ON DELETE CASCADE
);
-- Documents of up to a page stay in the row as they are. Above 2 KB, which 40 fields reach, PostgreSQL
-- would move them out and unpack them again for every value that a filter or an order looks at.
ALTER TABLE app.base_entry SET (toast_tuple_target = 8160);
CREATE INDEX base_entry_order_idx ON app.base_entry (table_id, position, id);
CREATE INDEX base_entry_doc_idx ON app.base_entry USING gin (doc jsonb_path_ops);

REVOKE UPDATE, DELETE ON app.base_field, app.base_field_option FROM buketz_app;
GRANT UPDATE (name, description, number_format, currency, required, default_value, position)
  ON app.base_field TO buketz_app;
GRANT UPDATE (name, color, position, active) ON app.base_field_option TO buketz_app;
REVOKE INSERT, UPDATE, DELETE ON app.base_entry FROM buketz_app;

ALTER TABLE app.base_field ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_field_select ON app.base_field FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY base_field_insert ON app.base_field FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));
CREATE POLICY base_field_update ON app.base_field FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.manage'))
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));

ALTER TABLE app.base_field_option ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_field_option_select ON app.base_field_option FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY base_field_option_insert ON app.base_field_option FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));
CREATE POLICY base_field_option_update ON app.base_field_option FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.manage'))
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));

ALTER TABLE app.base_entry ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_entry_select ON app.base_entry FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view')));

-- Checks the right once per table and counts in the index, where the policy would read every row.
CREATE FUNCTION app.base_entry_count(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM app.base_table bt
                            WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.view'))
              THEN (SELECT count(*)::integer FROM app.base_entry e WHERE e.table_id = t)
              ELSE 0 END
$$;

-- A deleted account is nobody's default any more.
CREATE FUNCTION app.remove_account_base_defaults() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_field SET default_value = NULL
   WHERE type = 'person' AND default_value = to_jsonb(NEW.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_base_defaults AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_account_base_defaults();

-- The first column is the name of an entry, which every table has from the start.
INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, position)
SELECT workspace_id, base_id, id, 'Name', 'text', 1 FROM app.base_table;
