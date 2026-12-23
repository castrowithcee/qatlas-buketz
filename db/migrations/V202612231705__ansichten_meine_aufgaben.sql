-- Views of the page with the tasks of the account. Unlike the views of the task list they have a
-- presentation and are not part of the changes.
ALTER TABLE app.workspace_view DROP CONSTRAINT workspace_view_kind_check;
ALTER TABLE app.workspace_view ADD CONSTRAINT workspace_view_kind_check
  CHECK (kind IN ('tasks', 'my_tasks'));
ALTER TABLE app.workspace_view
  ADD COLUMN presentation text CHECK (presentation IN ('list', 'board', 'table'));
ALTER TABLE app.workspace_view ADD CONSTRAINT workspace_view_presentation_kind_check
  CHECK ((kind = 'my_tasks') = (presentation IS NOT NULL));
