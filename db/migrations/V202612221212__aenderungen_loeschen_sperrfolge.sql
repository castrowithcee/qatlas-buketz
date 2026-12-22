-- Locks the heads of all affected workspaces beforehand, ordered by id, like everyone who holds
-- more than one: an acceptance into several workspaces would deadlock with the cleanup otherwise.
CREATE OR REPLACE FUNCTION app.delete_expired_changes() RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  workspaces uuid[];
  removed bigint;
BEGIN
  workspaces := ARRAY(
    SELECT h.workspace_id
      FROM app.change_head h
     WHERE EXISTS (SELECT 1 FROM app.change c
                    WHERE c.workspace_id = h.workspace_id
                      AND c.created_at < now() - interval '30 days')
     ORDER BY h.workspace_id
       FOR NO KEY UPDATE OF h
  );

  WITH expired AS (
    SELECT workspace_id, max(seq) AS through
      FROM app.change
     WHERE created_at < now() - interval '30 days'
       AND workspace_id = ANY (workspaces)
     GROUP BY workspace_id
  ), marked AS (
    UPDATE app.change_head h SET removed_through = e.through
      FROM expired e
     WHERE h.workspace_id = e.workspace_id
    RETURNING h.workspace_id, h.removed_through
  ), gone AS (
    DELETE FROM app.change c USING marked m
     WHERE c.workspace_id = m.workspace_id AND c.seq <= m.removed_through
    RETURNING 1
  )
  SELECT count(*) INTO removed FROM gone;
  RETURN removed;
END;
$$;
