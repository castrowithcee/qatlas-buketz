-- A view for a place on a page can also be a chart.
ALTER TABLE app.base_page_view DROP CONSTRAINT base_page_view_presentation_check;
ALTER TABLE app.base_page_view ADD CONSTRAINT base_page_view_presentation_check
  CHECK (presentation IN ('table', 'list', 'gallery', 'board', 'chart'));
