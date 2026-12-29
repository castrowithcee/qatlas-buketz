-- Pages that were deleted for good before the foreign keys were there.
DELETE FROM app.page_label l WHERE NOT EXISTS (SELECT 1 FROM app.page p WHERE p.id = l.page_id);

ALTER TABLE app.page_label
  VALIDATE CONSTRAINT page_label_page_fkey,
  VALIDATE CONSTRAINT page_label_label_fkey;
-- The first list with a filter should not have to guess.
ANALYZE app.page_label;
