-- Wakes the open change streams for the chat (src/lib/sync/chat.ts), apart from the changes, so that a message costs only
-- those who may read its channel. As every role that may connect can listen, it names the workspace and the channel and
-- nothing else. Every write moves the head once.

CREATE FUNCTION app.notify_chat_streams() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_chat', NEW.workspace_id || ' ' || NEW.channel_id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER chat_head_notify AFTER UPDATE OF last_seq ON app.chat_head
  FOR EACH ROW WHEN (OLD.last_seq <> NEW.last_seq) EXECUTE FUNCTION app.notify_chat_streams();
