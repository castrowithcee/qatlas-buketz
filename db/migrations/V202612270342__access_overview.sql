-- Who has access to what in the team of a workspace and through what, for whoever manages its members. It follows the
-- functions on which the checks are based. A new way to a place, an app or a page belongs into app.access_ways, a new
-- kind of place into app.place_names.
--
-- What the account does not see is a number of places at most, and in the list of places alone. Nothing tells of a
-- personal area or of what is in one, not even that something is left out.

-- Members from outside, and invitations that somebody can still accept.
CREATE FUNCTION app.external_accounts(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT m.user_id FROM app.workspace_member m
    JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL AND r.key = 'guest'
   WHERE m.workspace_id = ws
$$;
CREATE FUNCTION app.open_invitations(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT i.id FROM app.invitation i
   WHERE i.workspace_id = ws AND i.accepted_at IS NULL AND i.expires_at > now()
$$;

-- The numbers of the overview of the workspace, now from the same functions as the lists here.
CREATE OR REPLACE FUNCTION app.read_external_access(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  manages boolean;
  guest_names jsonb;
BEGIN
  IF NOT app.has_workspace_permission(ws, 'usage.view')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user a JOIN app.auth_two_factor f ON f.user_id = a.id
                     WHERE a.id = app.acting_account()
                       AND a.locked_at IS NULL AND a.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'may not see the usage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  manages := app.has_workspace_permission(ws, 'members.manage');
  SELECT COALESCE(jsonb_agg(a.name ORDER BY lower(a.name), a.id), '[]') INTO guest_names
    FROM app.auth_user a WHERE a.id IN (SELECT app.external_accounts(ws));
  RETURN jsonb_build_object(
    'externalAccounts', jsonb_array_length(guest_names),
    'externalNames', CASE WHEN manages THEN guest_names END,
    'publicLinks', (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY lower(l.name), l.id), '[]')
                      FROM app.public_links(ws) l),
    'openInvitations', CASE WHEN manages THEN (SELECT count(*) FROM app.open_invitations(ws)) END,
    'endsPublicLinks', app.acting_token() IS NULL AND app.has_workspace_permission(ws, 'places.manage'));
END;
$$;

-- Refuses whoever may not review access. Returns the places of the team that the account sees, to which everything
-- that is told is limited.
CREATE FUNCTION app.reviewed_places(ws uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF NOT app.has_workspace_permission(ws, 'members.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user a JOIN app.auth_two_factor f ON f.user_id = a.id
                     WHERE a.id = app.acting_account()
                       AND a.locked_at IS NULL AND a.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'may not review access' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.workspace_id = ws AND pl.kind <> 'personal' AND pl.area_id IS NULL
       -- As an array it is asked for once, and not for every place.
       AND pl.id = ANY (ARRAY(SELECT app.places_with_permission('project.view'))));
END;
$$;

-- How many places of the team are not among them, without those in the trash.
CREATE FUNCTION app.hidden_place_count(ws uuid, seen uuid[]) RETURNS integer
  LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer - cardinality(seen) FROM app.place pl
   WHERE pl.workspace_id = ws AND pl.kind <> 'personal' AND pl.area_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM app.trashed_place t WHERE t.place_id = pl.id)
$$;

CREATE FUNCTION app.place_names(places uuid[])
  RETURNS TABLE (place_id uuid, kind text, name text, archived boolean)
  LANGUAGE sql STABLE AS $$
  SELECT p.id, 'project', p.name, p.archived_at IS NOT NULL FROM app.project p WHERE p.id = ANY (places)
  UNION ALL
  SELECT t.id, 'teamspace', t.name, t.archived_at IS NOT NULL FROM app.teamspace t WHERE t.id = ANY (places)
  UNION ALL
  SELECT b.id, 'base', b.name, b.archived_at IS NOT NULL FROM app.base b WHERE b.id = ANY (places)
$$;

-- Apps in these bases that somebody can open.
CREATE FUNCTION app.open_apps(places uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT a.id FROM app.base_app a
   WHERE a.base_id = ANY (places) AND a.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
$$;

-- Every single way of these members to these places, to the apps in them and to the pages in them that are shared on
-- their own. A role for a place and a page, a level for an app. via: direct, group, lead or owner.
CREATE FUNCTION app.access_ways(accounts uuid[], places uuid[])
  RETURNS TABLE (user_id uuid, kind text, object_id uuid, role_id uuid, level text, via text, group_id uuid,
                 subpages boolean)
  LANGUAGE sql STABLE AS $$
  -- Both rows of a lead look the same when the group has the role of a manager itself, hence the number.
  SELECT x.user_id, x.kind, x.place_id, x.role_id, NULL::text,
         CASE WHEN x.group_id IS NULL THEN 'direct'
              WHEN x.role_id = x.group_role AND x.n = 1 THEN 'group' ELSE 'lead' END,
         x.group_id, NULL::boolean
    FROM (SELECT a.id AS user_id, pl.kind, r.place_id, r.role_id, r.group_id, g.role_id AS group_role,
                 row_number() OVER (PARTITION BY a.id, r.place_id, r.group_id, r.role_id) AS n
            FROM unnest(accounts) a (id)
           CROSS JOIN LATERAL app.place_roles(a.id) r
            JOIN app.place pl ON pl.id = r.place_id
            LEFT JOIN app.place_group g ON g.place_id = r.place_id AND g.group_id = r.group_id
           WHERE r.place_id = ANY (places)) x
  UNION ALL
  SELECT a.id, pl.kind, o.place_id, (SELECT app.manager_role()), NULL::text, 'owner', NULL::uuid, NULL::boolean
    FROM unnest(accounts) a (id)
   CROSS JOIN LATERAL app.owned_places(a.id) o
    JOIN app.place pl ON pl.id = o.place_id
   WHERE o.place_id = ANY (places)
  UNION ALL
  SELECT x.user_id, 'app', x.app_id, NULL::uuid, x.level,
         CASE WHEN x.group_id IS NULL THEN 'direct' ELSE 'group' END, x.group_id, NULL::boolean
    FROM (SELECT g.user_id, g.app_id, g.level, NULL::uuid AS group_id
            FROM app.base_app_access g WHERE g.user_id = ANY (accounts)
          UNION ALL
          SELECT gm.user_id, g.app_id, g.level, g.group_id
            FROM app.account_group_member gm JOIN app.base_app_access g ON g.group_id = gm.group_id
           WHERE gm.user_id = ANY (accounts)) x
   WHERE x.app_id = ANY (ARRAY(SELECT app.open_apps(places)))
  UNION ALL
  SELECT x.user_id, 'page', x.page_id, x.role_id, NULL::text,
         CASE WHEN x.group_id IS NULL THEN 'direct' ELSE 'group' END, x.group_id, x.subpages
    FROM (SELECT s.user_id, s.page_id, s.place_id, s.role_id, s.subpages, NULL::uuid AS group_id
            FROM app.page_share s WHERE s.user_id = ANY (accounts)
          UNION ALL
          SELECT gm.user_id, s.page_id, s.place_id, s.role_id, s.subpages, s.group_id
            FROM app.account_group_member gm JOIN app.page_share s ON s.group_id = gm.group_id
           WHERE gm.user_id = ANY (accounts)) x
    JOIN app.page p ON p.id = x.page_id AND p.deleted_at IS NULL
   WHERE x.place_id = ANY (places)
$$;

-- To how much each of them has access. Whoever has none is missing.
CREATE FUNCTION app.access_counts(accounts uuid[], places uuid[])
  RETURNS TABLE (user_id uuid, place_count integer, app_count integer, page_count integer)
  LANGUAGE sql STABLE AS $$
  SELECT w.user_id,
         (count(DISTINCT w.object_id) FILTER (WHERE w.kind NOT IN ('app', 'page')))::integer,
         (count(DISTINCT w.object_id) FILTER (WHERE w.kind = 'app'))::integer,
         (count(DISTINCT w.object_id) FILTER (WHERE w.kind = 'page'))::integer
    FROM app.access_ways(accounts, places) w
   GROUP BY w.user_id
$$;

-- One row for each of them and what they have access to, with the strongest role, as in src/lib/places/roles.ts. via
-- holds the ways that give it, besides all others.
CREATE FUNCTION app.access_entries(accounts uuid[], places uuid[])
  RETURNS TABLE (user_id uuid, kind text, object_id uuid, role text, strength integer, subpages boolean,
                 via jsonb, besides jsonb)
  LANGUAGE sql STABLE AS $$
  SELECT n.user_id, n.kind, n.object_id, min(n.role) FILTER (WHERE n.strongest), max(n.strength)::integer,
         bool_or(n.subpages),
         jsonb_agg(n.way ORDER BY n.rank, n.group_name, n.group_id) FILTER (WHERE n.strongest),
         COALESCE(jsonb_agg(n.way ORDER BY n.strength DESC, n.rank, n.group_name, n.group_id)
                    FILTER (WHERE NOT n.strongest), '[]')
    FROM (SELECT s.*, s.role_key = first_value(s.role_key) OVER (
                   PARTITION BY s.user_id, s.kind, s.object_id
                   ORDER BY s.strength DESC, lower(s.role), s.role_key) AS strongest
            FROM (SELECT w.user_id, w.kind, w.object_id, w.subpages, w.group_id, lower(g.name) AS group_name,
                         COALESCE(w.role_id::text, w.level) AS role_key, COALESCE(r.name, w.level) AS role,
                         CASE w.level WHEN 'edit' THEN 2 WHEN 'view' THEN 1
                           ELSE (SELECT count(*) FROM app.role_permission rp WHERE rp.role_id = w.role_id) END
                           AS strength,
                         array_position(ARRAY['direct', 'group', 'lead', 'owner'], w.via) AS rank,
                         jsonb_build_object(
                           'kind', w.via,
                           'group', CASE WHEN g.id IS NOT NULL THEN jsonb_build_object('id', g.id, 'name', g.name) END,
                           'role', COALESCE(r.name, w.level)) AS way
                    FROM app.access_ways(accounts, places) w
                    LEFT JOIN app.role r ON r.id = w.role_id
                    LEFT JOIN app.account_group g ON g.id = w.group_id) s) n
   GROUP BY n.user_id, n.kind, n.object_id
$$;

REVOKE EXECUTE ON FUNCTION app.external_accounts(uuid), app.open_invitations(uuid), app.reviewed_places(uuid),
  app.hidden_place_count(uuid, uuid[]), app.place_names(uuid[]), app.open_apps(uuid[]),
  app.access_ways(uuid[], uuid[]), app.access_counts(uuid[], uuid[]), app.access_entries(uuid[], uuid[]) FROM PUBLIC;

-- What the app asks. Each list begins after the entry that the after_ values name, null for the first page, and gives
-- its sort key with every entry. total counts what matches the search.

-- The members, or guests followed by open invitations. An address is shown to and found by a person alone, never by a
-- token, whose sort key does not hold it either.
CREATE FUNCTION app.read_access_people(
  ws uuid, only_external boolean, only_account uuid, wanted text,
  page_size integer, after_rank integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
  guests uuid[] := ARRAY(SELECT app.external_accounts(ws));
  by_person boolean := app.acting_token() IS NULL;
BEGIN
  RETURN (
    WITH found AS MATERIALIZED (
      SELECT 0 AS rank, lower(a.name) AS sort_name, a.id AS entry_id
        FROM app.workspace_member m JOIN app.auth_user a ON a.id = m.user_id
       WHERE m.workspace_id = ws AND (only_account IS NULL OR a.id = only_account)
         AND (NOT only_external OR a.id = ANY (guests))
         AND (wanted IS NULL OR strpos(lower(a.name), lower(wanted)) > 0
           OR (by_person AND strpos(a.email, lower(wanted)) > 0))
      UNION ALL
      SELECT 1, CASE WHEN by_person THEN i.email ELSE lower(COALESCE(i.name, '')) END, i.id
        FROM app.invitation i
       WHERE only_external AND i.id = ANY (ARRAY(SELECT app.open_invitations(ws)))
         AND (wanted IS NULL OR strpos(lower(i.name), lower(wanted)) > 0
           OR (by_person AND strpos(i.email, lower(wanted)) > 0))
    ), listed AS MATERIALIZED (
      SELECT f.* FROM found f
       WHERE after_id IS NULL OR (f.rank, f.sort_name, f.entry_id) > (after_rank, after_name, after_id)
       ORDER BY f.rank, f.sort_name, f.entry_id
       LIMIT page_size
    ), entry AS (
      SELECT l.*, jsonb_build_object(
               'kind', 'account', 'id', a.id, 'name', a.name, 'email', CASE WHEN by_person THEN a.email END,
               'role', r.name, 'external', a.id = ANY (guests),
               'locked', a.locked_at IS NOT NULL,
               'groups', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name)
                                                    ORDER BY lower(g.name), g.id), '[]')
                            FROM app.account_group_member gm JOIN app.account_group g ON g.id = gm.group_id
                           WHERE gm.user_id = a.id AND gm.workspace_id = ws),
               'placeCount', COALESCE(c.place_count, 0), 'appCount', COALESCE(c.app_count, 0),
               'pageCount', COALESCE(c.page_count, 0)) AS item
        FROM listed l
        JOIN app.auth_user a ON a.id = l.entry_id
        JOIN app.workspace_member m ON m.workspace_id = ws AND m.user_id = a.id
        JOIN app.role r ON r.id = m.role_id
        LEFT JOIN app.access_counts(ARRAY(SELECT x.entry_id FROM listed x WHERE x.rank = 0), seen) c
          ON c.user_id = a.id
       WHERE l.rank = 0
      UNION ALL
      SELECT l.*, jsonb_build_object(
               'kind', 'invitation', 'id', i.id, 'name', i.name, 'email', CASE WHEN by_person THEN i.email END,
               'role', r.name, 'expiresAt', i.expires_at)
        FROM listed l
        JOIN app.invitation i ON i.id = l.entry_id
        LEFT JOIN app.role r ON r.id = i.role_id
       WHERE l.rank = 1
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM found f WHERE f.rank = 0),
      'invitations', (SELECT count(*) FROM found f WHERE f.rank = 1),
      'hidesPlaces', app.hidden_place_count(ws, seen) > 0,
      'items', COALESCE(jsonb_agg(
        e.item || jsonb_build_object('sort', jsonb_build_object('rank', e.rank, 'name', e.sort_name, 'id', e.entry_id))
        ORDER BY e.rank, e.sort_name, e.entry_id), '[]'))
      FROM entry e);
END;
$$;

-- What one member has access to: projects, teamspaces, bases, apps and shared pages, each by name.
CREATE FUNCTION app.read_access_of_person(
  ws uuid, of_account uuid, page_size integer, after_rank integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
BEGIN
  RETURN (
    WITH named AS (
      SELECT array_position(ARRAY['project', 'teamspace', 'base', 'app', 'page'], e.kind) AS rank,
             lower(COALESCE(n.name, a.name, p.title)) AS sort_name, e.object_id,
             jsonb_build_object(
               'kind', e.kind, 'id', e.object_id, 'name', COALESCE(n.name, a.name, p.title),
               'archived', COALESCE(n.archived, false),
               'place', CASE WHEN i.place_id IS NOT NULL
                          THEN jsonb_build_object('kind', i.kind, 'id', i.place_id, 'name', i.name) END,
               'role', e.role, 'subpages', e.subpages, 'via', e.via, 'besides', e.besides) AS item
        FROM app.access_entries(
               ARRAY(SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws AND m.user_id = of_account),
               seen) e
        LEFT JOIN app.place_names(seen) n ON n.place_id = e.object_id
        LEFT JOIN app.base_app a ON e.kind = 'app' AND a.id = e.object_id
        LEFT JOIN app.page p ON e.kind = 'page' AND p.id = e.object_id
        LEFT JOIN app.place_names(seen) i ON i.place_id = COALESCE(a.base_id, p.place_id)
    ), listed AS (
      SELECT x.* FROM named x
       WHERE after_id IS NULL OR (x.rank, x.sort_name, x.object_id) > (after_rank, after_name, after_id)
       ORDER BY x.rank, x.sort_name, x.object_id
       LIMIT page_size
    )
    SELECT COALESCE(jsonb_agg(
             l.item || jsonb_build_object('sort', jsonb_build_object('rank', l.rank, 'name', l.sort_name, 'id', l.object_id))
             ORDER BY l.rank, l.sort_name, l.object_id), '[]')
      FROM listed l);
END;
$$;

-- The places by kind and name, then the apps that somebody can open without a role in their base.
CREATE FUNCTION app.read_access_places(
  ws uuid, only_object uuid, wanted text,
  page_size integer, after_rank integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
  guests uuid[] := ARRAY(SELECT app.external_accounts(ws));
  managed uuid[] := CASE WHEN app.acting_token() IS NULL
                      THEN ARRAY(SELECT app.places_with_permission('project.manage')) ELSE '{}' END;
BEGIN
  RETURN (
    WITH published AS MATERIALIZED (
      SELECT COALESCE(s.teamspace_id, l.id) AS object_id
        FROM app.public_links(ws) l LEFT JOIN app.public_share s ON l.kind = 'teamspace' AND s.id = l.id
       WHERE l.kind IN ('teamspace', 'app')
    ), found AS MATERIALIZED (
      SELECT o.*, lower(o.name) AS sort_name
        FROM (SELECT array_position(ARRAY['project', 'teamspace', 'base'], n.kind) AS rank,
                     n.kind, n.place_id AS object_id, n.name, n.archived, n.place_id
                FROM app.place_names(seen) n
              UNION ALL
              SELECT 4, 'app', a.id, a.name, false, a.base_id
                FROM app.base_app a
               WHERE a.id = ANY (ARRAY(SELECT app.open_apps(seen)))
                 AND (EXISTS (SELECT 1 FROM app.base_app_access g WHERE g.app_id = a.id AND g.invitation_id IS NULL)
                   OR a.id IN (SELECT u.object_id FROM published u))) o
       WHERE (only_object IS NULL OR o.object_id = only_object)
         AND (wanted IS NULL OR strpos(lower(o.name), lower(wanted)) > 0)
    ), listed AS MATERIALIZED (
      SELECT f.* FROM found f
       WHERE after_id IS NULL OR (f.rank, f.sort_name, f.object_id) > (after_rank, after_name, after_id)
       ORDER BY f.rank, f.sort_name, f.object_id
       LIMIT page_size
    ), counted AS (
      SELECT w.object_id, count(DISTINCT w.user_id) AS people,
             count(DISTINCT w.user_id) FILTER (WHERE w.user_id = ANY (guests)) AS guest_count
        FROM app.access_ways(
               ARRAY(SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws),
               ARRAY(SELECT x.place_id FROM listed x)) w
       GROUP BY w.object_id
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM found),
      'hiddenPlaces', app.hidden_place_count(ws, seen),
      'items', COALESCE(jsonb_agg(jsonb_build_object(
        'kind', l.kind, 'id', l.object_id, 'name', l.name, 'archived', l.archived,
        'base', CASE WHEN l.kind = 'app' THEN jsonb_build_object('id', b.id, 'name', b.name) END,
        'personCount', COALESCE(c.people, 0), 'guestCount', COALESCE(c.guest_count, 0),
        'public', l.object_id IN (SELECT u.object_id FROM published u),
        'canManage', l.place_id = ANY (managed),
        'sort', jsonb_build_object('rank', l.rank, 'name', l.sort_name, 'id', l.object_id))
        ORDER BY l.rank, l.sort_name, l.object_id), '[]'))
      FROM listed l
      LEFT JOIN counted c ON c.object_id = l.object_id
      LEFT JOIN app.base b ON l.kind = 'app' AND b.id = l.place_id);
END;
$$;

-- Who has access to one place or app, the strongest first and then by name, and every group with a role there, also
-- one without members.
CREATE FUNCTION app.read_access_to_place(
  ws uuid, of_object uuid, page_size integer, after_rank integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  guests uuid[] := ARRAY(SELECT app.external_accounts(ws));
  -- Nothing for a place that the account does not see.
  there uuid[] := ARRAY(
    SELECT s.id FROM unnest(app.reviewed_places(ws)) s (id)
     WHERE s.id = of_object OR s.id = (SELECT a.base_id FROM app.base_app a WHERE a.id = of_object));
BEGIN
  RETURN (
    WITH named AS (
      SELECT -e.strength AS rank, lower(a.name) AS sort_name, a.id AS account_id,
             jsonb_build_object(
               'id', a.id, 'name', a.name, 'external', a.id = ANY (guests),
               'locked', a.locked_at IS NOT NULL, 'role', e.role, 'via', e.via, 'besides', e.besides) AS item
        FROM app.access_entries(
               ARRAY(SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws), there) e
        JOIN app.auth_user a ON a.id = e.user_id
       WHERE e.object_id = of_object
    ), listed AS (
      SELECT x.* FROM named x
       WHERE after_id IS NULL OR (x.rank, x.sort_name, x.account_id) > (after_rank, after_name, after_id)
       ORDER BY x.rank, x.sort_name, x.account_id
       LIMIT page_size
    )
    SELECT jsonb_build_object(
      'groups', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'id', g.id, 'name', g.name, 'role', x.role, 'responsible', x.responsible,
                 'memberCount', (SELECT count(*) FROM app.account_group_member gm WHERE gm.group_id = g.id))
                 ORDER BY lower(g.name), g.id), '[]')
          FROM (SELECT pg.group_id, r.name AS role, pg.responsible
                  FROM app.place_group pg JOIN app.role r ON r.id = pg.role_id
                 WHERE pg.place_id = of_object AND pg.place_id = ANY (there)
                UNION ALL
                SELECT aa.group_id, aa.level, false FROM app.base_app_access aa
                 WHERE aa.app_id = of_object AND aa.group_id IS NOT NULL
                   AND aa.app_id = ANY (ARRAY(SELECT app.open_apps(there)))) x
          JOIN app.account_group g ON g.id = x.group_id),
      'items', COALESCE(jsonb_agg(
        l.item || jsonb_build_object('sort', jsonb_build_object('rank', l.rank, 'name', l.sort_name, 'id', l.account_id))
        ORDER BY l.rank, l.sort_name, l.account_id), '[]'))
      FROM listed l);
END;
$$;

-- The public links by name. The secret in an address only for a person who manages the place, and never the one of a
-- link for guests, of which the database holds only the hash.
CREATE FUNCTION app.read_access_links(
  ws uuid, wanted text, page_size integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
  managed uuid[] := CASE WHEN app.acting_token() IS NULL
                      THEN ARRAY(SELECT app.places_with_permission('project.manage')) ELSE '{}' END;
BEGIN
  RETURN (
    WITH found AS MATERIALIZED (
      SELECT l.id, l.kind, l.name, lower(l.name) AS sort_name
        FROM app.public_links(ws) l
       WHERE wanted IS NULL OR strpos(lower(l.name), lower(wanted)) > 0
    ), listed AS (
      SELECT f.* FROM found f
       WHERE after_id IS NULL OR (f.sort_name, f.id) > (after_name, after_id)
       ORDER BY f.sort_name, f.id
       LIMIT page_size
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM found),
      'hidesPlaces', app.hidden_place_count(ws, seen) > 0,
      'items', COALESCE(jsonb_agg(jsonb_build_object(
        'id', l.id, 'kind', l.kind, 'name', l.name,
        'targetId', COALESCE(s.page_id, s.teamspace_id, x.app_id, g.board_id),
        'place', jsonb_build_object('kind', n.kind, 'id', n.place_id, 'name', n.name),
        'pageCount', CASE WHEN l.kind = 'teamspace' THEN
          (SELECT count(*) FROM app.page p WHERE p.place_id = n.place_id AND p.deleted_at IS NULL) END,
        'createdOn', to_char(COALESCE(s.created_at, x.created_at, g.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
        'expiresAt', g.expires_at, 'mayDraw', g.may_draw,
        'token', CASE WHEN n.place_id = ANY (managed) THEN s.token END,
        'address', CASE WHEN n.place_id = ANY (managed) THEN COALESCE(a.address, a.id::text) END,
        'sort', jsonb_build_object('rank', 0, 'name', l.sort_name, 'id', l.id))
        ORDER BY l.sort_name, l.id), '[]'))
      FROM listed l
      LEFT JOIN app.public_share s ON l.kind IN ('page', 'teamspace') AND s.id = l.id
      LEFT JOIN app.base_app_public x ON l.kind = 'app' AND x.app_id = l.id
      LEFT JOIN app.base_app a ON a.id = x.app_id
      LEFT JOIN app.board_guest_link g ON l.kind = 'board' AND g.id = l.id
      LEFT JOIN app.place_names(seen) n ON n.place_id = COALESCE(s.place_id, x.base_id, g.place_id));
END;
$$;

-- For the list of the members: what each of them has access to. Whoever has none is missing.
CREATE FUNCTION app.read_access_counts(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_object_agg(c.user_id, jsonb_build_object(
             'placeCount', c.place_count, 'appCount', c.app_count, 'pageCount', c.page_count)), '{}')
      FROM app.access_counts(
             ARRAY(SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws), seen) c);
END;
$$;

REVOKE EXECUTE ON FUNCTION
  app.read_access_people(uuid, boolean, uuid, text, integer, integer, text, uuid),
  app.read_access_of_person(uuid, uuid, integer, integer, text, uuid),
  app.read_access_places(uuid, uuid, text, integer, integer, text, uuid),
  app.read_access_to_place(uuid, uuid, integer, integer, text, uuid),
  app.read_access_links(uuid, text, integer, text, uuid),
  app.read_access_counts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.read_access_people(uuid, boolean, uuid, text, integer, integer, text, uuid),
  app.read_access_of_person(uuid, uuid, integer, integer, text, uuid),
  app.read_access_places(uuid, uuid, text, integer, integer, text, uuid),
  app.read_access_to_place(uuid, uuid, integer, integer, text, uuid),
  app.read_access_links(uuid, text, integer, text, uuid),
  app.read_access_counts(uuid) TO buketz_app;
