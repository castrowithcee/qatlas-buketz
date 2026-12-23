-- app.delete_account renames the tokens of the account. The copy of the name at the pages they put
-- into the trash follows, like that at attachments.
CREATE FUNCTION app.rename_page_deletion_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_page_deletion_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_page_deletion_token();

-- What accounts deleted before left behind.
UPDATE app.page p SET deleted_token_name = t.name
  FROM app.api_token t JOIN app.auth_user u ON u.id = t.user_id
 WHERE p.deleted_by_token = t.id AND u.deleted_at IS NOT NULL
   AND p.deleted_token_name IS DISTINCT FROM t.name;
