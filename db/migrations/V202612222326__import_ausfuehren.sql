-- Executing an import: how far the worker is with every task of it, and comments that somebody else
-- wrote in the source.

-- Who wrote the comment in the source, as text. created_by names whoever imported it, who is not its
-- author. NULL for a comment written in Buketz.
ALTER TABLE app.task_comment ADD COLUMN imported_author text CHECK (imported_author <> '');
-- On top of task_comment_update: an imported comment is nobody's own. Nobody changes its text, and
-- only managers delete it.
CREATE POLICY task_comment_imported ON app.task_comment AS RESTRICTIVE FOR UPDATE
  USING (imported_author IS NULL OR app.has_task_permission(task_id, 'project.manage'))
  WITH CHECK (imported_author IS NULL OR deleted_at IS NOT NULL);

ALTER TABLE app.task_import_item
  -- What the execution has to do next for this task. It changes in the transaction that does it, so an
  -- execution goes on wherever it was interrupted. A new preview starts it over.
  ADD COLUMN step text NOT NULL DEFAULT 'task' CHECK (step IN ('task', 'links', 'comments', 'done')),
  -- What became of the task, NULL until its first step.
  ADD COLUMN executed text CHECK (executed IN (
    'created', 'unchanged', 'overwritten', 'trashed', 'rejected')),
  -- Why the task or a part of it was not taken over (src/lib/import/rules.ts).
  ADD COLUMN problems jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN comments_added integer NOT NULL DEFAULT 0,
  ADD CHECK ((step = 'task') = (executed IS NULL));
