-- From here on every new assignment gets a number. The trigger waits for whoever is writing assignments and holds up
-- new ones until the commit, so the count is that of all without a number. These numbers stay free for them.
CREATE TRIGGER task_project_number AFTER INSERT ON app.task_project REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION app.number_tasks();

DO $$
BEGIN
  PERFORM setval(app.task_number_sequence(c.project_id)::regclass, c.tasks + 1, false)
     FROM (SELECT tp.project_id, count(*) AS tasks FROM app.task_project tp GROUP BY tp.project_id) c;
END;
$$;
