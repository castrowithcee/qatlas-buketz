-- Several tasks can be created in one transaction. With its start as their time they would share
-- it, and the order of creation would be lost.
ALTER TABLE app.task
  ALTER COLUMN created_at SET DEFAULT clock_timestamp(),
  ALTER COLUMN updated_at SET DEFAULT clock_timestamp();
