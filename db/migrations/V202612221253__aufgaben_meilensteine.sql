-- A milestone is a task with a mark, not an object or a task type of its own.
ALTER TABLE app.task ADD COLUMN milestone boolean NOT NULL DEFAULT false;
