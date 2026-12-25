-- A saved view of the project overview can be a Gantt chart.
ALTER TABLE app.project_list_view DROP CONSTRAINT project_list_view_presentation_check;
ALTER TABLE app.project_list_view ADD CONSTRAINT project_list_view_presentation_check
  CHECK (presentation IN ('table', 'board', 'gantt'));
