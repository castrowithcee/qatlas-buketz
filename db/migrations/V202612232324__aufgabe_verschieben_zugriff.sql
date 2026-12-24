-- For moving a task from one project to another: whether an account no longer holds the permission
-- once the task has left source and is in target. About members the acting account sees there.
CREATE FUNCTION app.lacks_after_move(account uuid, t uuid, source uuid, target uuid, perm text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.may_share_task(t) AND app.may_share_tasks_of(target)
     AND NOT app.account_has_task_permission(account, t, perm, source)
     AND NOT app.account_has_place_permission(account, target, perm)
$$;
