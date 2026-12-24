-- A saved view of the entries of a table can also be a gallery or a board.
ALTER TABLE app.base_view DROP CONSTRAINT base_view_presentation_check;
ALTER TABLE app.base_view ADD CONSTRAINT base_view_presentation_check
  CHECK (presentation IN ('table', 'list', 'gallery', 'board'));
