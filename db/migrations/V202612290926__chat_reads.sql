-- Tells the open streams of an account that it has read in a channel, so that its other devices follow. Apart from the
-- messages, so that nobody else is woken. As every role that may connect can listen, it names the account and the channel
-- and nothing else.

CREATE FUNCTION app.notify_chat_reads() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_chat_reads', NEW.user_id || ' ' || NEW.channel_id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER chat_channel_member_read_notify AFTER UPDATE OF read_position ON app.chat_channel_member
  FOR EACH ROW WHEN (OLD.read_position <> NEW.read_position) EXECUTE FUNCTION app.notify_chat_reads();
