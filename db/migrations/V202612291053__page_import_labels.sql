-- An import takes over labels instead of one type. The columns of the type stay and are still written, because an older
-- version of the app still runs during the update. Where the new ones are empty, the type counts.

-- The names that the source gives the page, NULL when it says nothing about labels.
ALTER TABLE app.page_import_item ADD COLUMN source_labels jsonb;
-- What the last import gave the page, by id.
ALTER TABLE app.page_import_origin ADD COLUMN label_ids uuid[];
