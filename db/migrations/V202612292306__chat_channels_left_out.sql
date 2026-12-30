-- For the export of a workspace: how many channels it leaves out because the acting account does not read them. It is a
-- member, so it may know that there are others, but only their number, also of private ones.
--
-- Like app.places_left_out it does not count what is in the trash, itself or with its place, nor what is switched off.
-- Direct conversations are no part of the number: they are nobody's business but that of the two. A new kind is left out
-- until somebody decides about it. For a token there is no chat, so it is told nothing, which is null.
CREATE FUNCTION app.chat_channels_left_out(ws uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.acting_token() IS NULL AND app.is_workspace_member(ws) THEN (
    SELECT count(*)::integer
      FROM app.chat_channel c
     WHERE c.workspace_id = ws AND c.kind IN ('open', 'private', 'place')
       AND c.deleted_at IS NULL AND c.disabled_at IS NULL AND c.purge_started_at IS NULL
       AND (c.place_id IS NULL OR EXISTS (
         SELECT 1 FROM app.place p WHERE p.id = c.place_id AND p.area_id IS NULL AND NOT app.is_place_trashed(p.id)))
       AND c.id <> ALL (ARRAY(SELECT app.readable_chat_channels()))) END
$$;
