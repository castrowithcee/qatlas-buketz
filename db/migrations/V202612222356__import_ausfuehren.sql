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
  -- Whether a manager of the project chose the task of an earlier import to be overwritten.
  ADD COLUMN overwrite boolean NOT NULL DEFAULT false,
  -- The version of that task in the preview, then the one its overwriting made. Whatever has another
  -- one was changed by somebody else.
  ADD COLUMN task_version integer,
  -- How far below the top the task will be. Parents are set from the top down, so that no cycle
  -- arises on the way.
  ADD COLUMN depth integer NOT NULL DEFAULT 0,
  -- How the task in Buketz compares with the source once the execution is over.
  ADD COLUMN comparison jsonb,
  ADD CHECK ((step = 'task') = (executed IS NULL));

-- What the source and Buketz hold once the import is executed, only while it is.
ALTER TABLE app.task_import ADD COLUMN reconciliation jsonb;

-- An executed import has no time limit, so the cleanup of the worker also takes those of a deleted
-- account, whose row stays. The deletion itself must not wait for an import that is being executed.
CREATE POLICY task_import_ownerless_select ON app.task_import FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL
         AND created_by IN (SELECT u.id FROM app.auth_user u WHERE u.deleted_at IS NOT NULL));
CREATE POLICY task_import_ownerless_delete ON app.task_import FOR DELETE
  USING (app.acting_account() IS NULL
         AND created_by IN (SELECT u.id FROM app.auth_user u WHERE u.deleted_at IS NOT NULL));
