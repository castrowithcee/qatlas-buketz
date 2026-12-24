-- A saved view of tasks can also be shown as a Gantt chart.
ALTER TABLE app.saved_view DROP CONSTRAINT saved_view_presentation_check;
ALTER TABLE app.saved_view ADD CONSTRAINT saved_view_presentation_check
  CHECK (presentation IN ('list', 'board', 'table', 'calendar', 'gantt'));

ALTER TABLE app.workspace_view DROP CONSTRAINT workspace_view_presentation_check;
ALTER TABLE app.workspace_view ADD CONSTRAINT workspace_view_presentation_check
  CHECK (presentation IN ('list', 'board', 'table', 'calendar', 'gantt'));
