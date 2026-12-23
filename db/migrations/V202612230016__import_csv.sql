-- What only an import of a CSV file has: the columns that were not mapped, whether the file lacks
-- ids of the source, and the rows that were left out, each with line, column and reason
-- (src/lib/import/columns.ts). NULL for an upload in the import format. The policies and grants of
-- app.task_import cover the column.
ALTER TABLE app.task_import ADD COLUMN csv jsonb;
