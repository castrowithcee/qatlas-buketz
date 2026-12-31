-- The app is called Qatlas One now, before it was Buketz. What it wrote under the former name stays readable, see
-- src/lib/former-name.ts. Here the stored names of formats and sources change, so that an export of before and one of
-- today are the same origin and an import finds what it brought already.
--
-- Roles, channels and settings of transactions keep the former name for good: earlier migrations name them, and those
-- never change. Nobody but whoever runs the database sees them.

ALTER TABLE app.page_import DROP CONSTRAINT page_import_format_check;
UPDATE app.page_import
   SET format = 'qatlas-one-page', source = CASE source WHEN 'buketz-page' THEN 'qatlas-one-page' ELSE source END
 WHERE format = 'buketz-page';
ALTER TABLE app.page_import ADD CONSTRAINT page_import_format_check CHECK (format IN ('markdown', 'qatlas-one-page'));
UPDATE app.page_import_source SET source = 'qatlas-one-page' WHERE source = 'buketz-page';
UPDATE app.page_import_origin SET source = 'qatlas-one-page' WHERE source = 'buketz-page';

ALTER TABLE app.base_import DROP CONSTRAINT base_import_format_check;
UPDATE app.base_import SET format = 'qatlas-one-base' WHERE format = 'buketz-base';
ALTER TABLE app.base_import ADD CONSTRAINT base_import_format_check CHECK (format IN ('qatlas-one-base', 'csv'));
UPDATE app.base_import SET source = regexp_replace(source, '^buketz:', 'qatlas-one:', 'i')
 WHERE source ~* '^buketz:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
UPDATE app.base_import_source SET source = regexp_replace(source, '^buketz:', 'qatlas-one:', 'i')
 WHERE source ~* '^buketz:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
UPDATE app.base_import_origin SET source = regexp_replace(source, '^buketz:', 'qatlas-one:', 'i')
 WHERE source ~* '^buketz:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';

-- The counts and findings of imports under the names that the API gives them.
UPDATE app.task_import SET reconciliation = replace(reconciliation::text, '"buketz": ', '"here": ')::jsonb
 WHERE reconciliation IS NOT NULL;
UPDATE app.page_import SET reconciliation = replace(reconciliation::text, '"buketz": ', '"here": ')::jsonb
 WHERE reconciliation IS NOT NULL;
UPDATE app.page_import SET summary = replace(summary::text, '"changedInBuketz": ', '"changedHere": ')::jsonb
 WHERE summary::text LIKE '%"changedInBuketz": %';
UPDATE app.page_import_item
   SET result = replace(result::text, '"changedInBuketz": ', '"changedHere": ')::jsonb,
       comparison = replace(comparison::text, '"changedInBuketz": ', '"changedHere": ')::jsonb
 WHERE result::text LIKE '%"changedInBuketz": %' OR comparison::text LIKE '%"changedInBuketz": %';

-- As before, also with the new form of a mention. Of the old form nothing changes, so nothing is indexed anew.
CREATE OR REPLACE FUNCTION app.chat_search_text(body text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT regexp_replace(
    regexp_replace(normalize(body, NFC), '\[(@[^]]*)\]\((?:qatlas-one|buketz):(?:account|agent)/[0-9a-f-]{36}\)', '\1', 'gi'),
    ':ref\[[^]]*\]\{[^}]*\}|(?:https?:/)?/[^\s<>()]*[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[^\s<>()]*', '[…]', 'gi')
$$;
