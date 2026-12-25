-- Where the cards of the diagram of the relations of a base stand, the same for everybody who sees it.
-- A card is a table, of this base or of another one, or one of the things that are not tables.

CREATE TABLE app.base_diagram_position (
  workspace_id uuid    NOT NULL,
  base_id      uuid    NOT NULL,
  table_id     uuid    REFERENCES app.base_table_with_trash (id) ON DELETE CASCADE,
  kind         text    CHECK (kind IN ('task', 'project', 'page', 'hidden')),
  x            integer NOT NULL CHECK (x BETWEEN 0 AND 20000),
  y            integer NOT NULL CHECK (y BETWEEN 0 AND 20000),
  CHECK ((table_id IS NULL) <> (kind IS NULL)),
  UNIQUE NULLS NOT DISTINCT (base_id, table_id, kind),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_diagram_position_table_idx ON app.base_diagram_position (table_id);

ALTER TABLE app.base_diagram_position ENABLE ROW LEVEL SECURITY;
-- The position of a table that the account does not see would tell that it exists.
CREATE POLICY base_diagram_position_select ON app.base_diagram_position FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
         AND (table_id IS NULL OR table_id IN (SELECT t.id FROM app.base_table t)));
CREATE POLICY base_diagram_position_insert ON app.base_diagram_position FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));
CREATE POLICY base_diagram_position_update ON app.base_diagram_position FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.manage'));
