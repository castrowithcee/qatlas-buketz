-- An import of pages also takes an archive that Buketz itself has exported (src/lib/export/page-format.ts).
-- What was uploaded tells it, so the format is known once it is read. Its pages and files have the source
-- 'buketz-page' and their id in the instance they come from as path.
ALTER TABLE app.page_import
  ADD COLUMN format text NOT NULL DEFAULT 'markdown' CHECK (format IN ('markdown', 'buketz-page'));
