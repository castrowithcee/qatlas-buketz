-- A page can be locked against changes by mistake. That is no right: whoever may edit in its place sets
-- and ends it. It covers title, type, content, symbol and the views of bases made for the page. Moving,
-- deleting, restoring and what is only derived from the content go on.
--
-- Checked here and not only by the operations, so that no way to write leaves it out.

ALTER TABLE app.page ADD COLUMN protection text NOT NULL DEFAULT 'none'
  CONSTRAINT page_protection_check CHECK (protection IN ('none', 'locked'));

CREATE FUNCTION app.refuse_locked_page() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'the page is locked' USING ERRCODE = 'check_violation', CONSTRAINT = 'page_locked';
END;
$$;
-- title_version: an entry of the history that says somebody set title and type.
CREATE TRIGGER page_locked AFTER UPDATE ON app.page
  FOR EACH ROW WHEN (
    OLD.protection = 'locked'
    AND (OLD.title, OLD.type_id, OLD.title_version) IS DISTINCT FROM (NEW.title, NEW.type_id, NEW.title_version))
  EXECUTE FUNCTION app.refuse_locked_page();

-- For what belongs to a page. The lock on its row makes a change and setting the protection wait for each
-- other. FOR KEY SHARE would not: the protection is no key. Definer: whoever writes may not see the page.
CREATE FUNCTION app.check_page_unlocked() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_protection text;
BEGIN
  SELECT p.protection INTO found_protection FROM app.page p WHERE p.id = NEW.page_id FOR SHARE;
  IF found_protection = 'locked' THEN
    RAISE EXCEPTION 'the page is locked' USING ERRCODE = 'check_violation', CONSTRAINT = 'page_locked';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_change_locked AFTER INSERT ON app.page_change
  FOR EACH ROW EXECUTE FUNCTION app.check_page_unlocked();
-- Both decide as well what the current content is.
CREATE TRIGGER page_state_locked AFTER INSERT ON app.page_state
  FOR EACH ROW EXECUTE FUNCTION app.check_page_unlocked();
CREATE TRIGGER page_head_locked AFTER UPDATE OF revision, state_revision ON app.page_head
  FOR EACH ROW WHEN ((OLD.revision, OLD.state_revision) IS DISTINCT FROM (NEW.revision, NEW.state_revision))
  EXECUTE FUNCTION app.check_page_unlocked();
-- No deletion: a view goes only with its table, and that belongs to the base.
CREATE TRIGGER base_page_view_locked AFTER INSERT OR UPDATE OF presentation, options ON app.base_page_view
  FOR EACH ROW WHEN (NEW.page_id IS NOT NULL) EXECUTE FUNCTION app.check_page_unlocked();
-- Without an account it is the worker, which releases an image that was chosen before.
CREATE TRIGGER symbol_locked AFTER INSERT OR UPDATE ON app.symbol
  FOR EACH ROW WHEN (NEW.page_id IS NOT NULL AND app.acting_account() IS NOT NULL)
  EXECUTE FUNCTION app.check_page_unlocked();

-- Open pages only read from now on, or are written again.
CREATE TRIGGER page_access_protected AFTER UPDATE OF protection ON app.page
  FOR EACH ROW WHEN (OLD.protection <> NEW.protection) EXECUTE FUNCTION app.notify_access('workspace_id');

-- Beside app.live_access, in the order asked. Null for a page that is gone.
CREATE FUNCTION app.live_page_protection(pages uuid[]) RETURNS SETOF text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.protection
    FROM unnest(pages) WITH ORDINALITY AS c (page, n) LEFT JOIN app.page p ON p.id = c.page
   ORDER BY c.n
$$;
