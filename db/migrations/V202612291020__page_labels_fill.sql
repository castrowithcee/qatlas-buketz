-- Every page gets the label of its type. Apart from the changes of the tables, which would lock them for as long as this
-- takes. Titles, versions and the search stay as they are: nobody has changed the pages.

INSERT INTO app.page_label (page_id, label_id, workspace_id)
SELECT p.id, t.label_id, t.workspace_id FROM app.page p JOIN app.page_type t ON t.id = p.type_id
 WHERE t.label_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- A page that got another type meanwhile still has the label of the one before. Whoever changes a type now waits for
-- the end of this, see app.follow_page_type.
SELECT pg_advisory_xact_lock(hashtextextended('page_label_fill', 0));
DELETE FROM app.page_label l
 USING app.page p JOIN app.page_type t ON t.id = p.type_id
 WHERE p.id = l.page_id AND t.label_id IS DISTINCT FROM l.label_id;
