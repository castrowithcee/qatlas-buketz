-- What the worker writes about a page locks from the outside in, like the deletion of a workspace or
-- place, see app.lock_places. Otherwise each could wait for the other: the search takes new words up,
-- and the changes of the workspace a new one, only while the workspace is there, and by then the page
-- was locked already.

-- As before, with the outer locks first.
CREATE OR REPLACE FUNCTION app.lock_page_content(of_page uuid) RETURNS jsonb
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.lock_places(ARRAY(
    SELECT p.place_id FROM app.page p WHERE p.id = of_page AND app.acting_account() IS NULL));
  -- The page first, like the job that follows the content.
  SELECT 1 FROM app.page p WHERE p.id = of_page AND app.acting_account() IS NULL FOR KEY SHARE;
  SELECT c.content FROM app.page_content c
   WHERE c.page_id = of_page AND app.acting_account() IS NULL FOR NO KEY UPDATE
$$;

CREATE OR REPLACE FUNCTION app.record_page_change(page uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_places(ARRAY(SELECT p.place_id FROM app.page p WHERE p.id = page));
  -- Locked before the head of the sequence, so that it does not move in between.
  SELECT p.workspace_id, p.place_id, p.version INTO found_page
    FROM app.page p WHERE p.id = page AND p.deleted_at IS NULL FOR SHARE;
  IF FOUND THEN
    PERFORM app.append_change(found_page.workspace_id, found_page.place_id, 'page', page,
      'upsert', found_page.version, NULL);
  END IF;
END;
$$;
