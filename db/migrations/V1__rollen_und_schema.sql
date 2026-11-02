-- Base structure: schema "app" and the runtime role's privileges.
-- The roles themselves are created by the db-roles config in compose.yaml (see there for why).
-- Domain tables and row level security policies follow with the domain model.

CREATE SCHEMA app;

GRANT USAGE ON SCHEMA app TO buketz_app;

-- Default privileges bind to the creating role (buketz_migrator, the role running this
-- migration), so every later table and sequence is DML-only for the runtime role.
ALTER DEFAULT PRIVILEGES IN SCHEMA app
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO buketz_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA app
  GRANT USAGE, SELECT ON SEQUENCES TO buketz_app;
