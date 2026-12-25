-- Handing over a base of a personal area to the team, like a project: it leaves the area for good and keeps its
-- id and everything in it. app.may_hand_over tells of both kinds.

CREATE OR REPLACE FUNCTION app.may_hand_over(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND app.has_place_permission(p, 'project.manage') AND EXISTS (
    SELECT 1 FROM app.place pl JOIN app.personal pe ON pe.id = pl.area_id
     WHERE pl.id = p AND pe.owner_id = app.acting_account())
$$;

-- As before, for a base as well. The history there is that of its files.
CREATE OR REPLACE FUNCTION app.handover_people(project uuid, managers uuid[], new_group uuid, group_role uuid)
  RETURNS TABLE (account_id uuid, role_id uuid, sees boolean, edits boolean, reads_history boolean,
                 saw boolean, read_history boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH own AS (
    SELECT pl.id, pl.workspace_id, COALESCE(p.history_access, 'editors') AS history_access
      FROM app.place pl LEFT JOIN app.project p ON p.id = pl.id
     WHERE pl.id = project AND app.may_hand_over(pl.id)
  ), held (account_id, role_id, is_named) AS (
    SELECT pm.user_id, pm.role_id, true FROM own JOIN app.place_member pm ON pm.place_id = own.id
     WHERE pm.user_id <> ALL (managers)
    UNION ALL
    SELECT wm.user_id, app.manager_role(), true FROM own
      JOIN app.workspace_member wm ON wm.workspace_id = own.workspace_id AND wm.user_id = ANY (managers)
    UNION ALL
    SELECT gm.user_id, r.id, true FROM own
      JOIN app.own_groups(own.workspace_id) g ON g.id = new_group
      JOIN app.account_group_member gm ON gm.group_id = g.id
     CROSS JOIN LATERAL (SELECT group_role UNION ALL SELECT app.manager_role() WHERE gm.lead) AS r (id)
    UNION ALL
    SELECT wm.user_id, app.manager_role(), false FROM own
      JOIN app.workspace_member wm ON wm.workspace_id = own.workspace_id
     WHERE app.role_has_permission(wm.role_id, 'places.manage')
  ), allowed AS (
    SELECT h.account_id, bool_or(rp.permission = 'project.view') AS sees,
           bool_or(rp.permission = 'project.edit') AS edits,
           bool_or(rp.permission = 'project.history' AND (
             own.history_access = 'editors' OR app.role_has_permission(h.role_id, 'project.manage'))) AS history
      FROM own CROSS JOIN held h JOIN app.role_permission rp ON rp.role_id = h.role_id
     GROUP BY h.account_id
  )
  SELECT x.id,
         (SELECT h.role_id FROM held h WHERE h.account_id = x.id AND h.is_named
           ORDER BY (SELECT count(*) FROM app.role_permission rp WHERE rp.role_id = h.role_id) DESC, h.role_id LIMIT 1),
         COALESCE(a.sees, false), COALESCE(a.edits, false), COALESCE(a.history, false),
         app.account_has_place_permission(x.id, own.id, 'project.view'),
         app.account_has_place_permission(x.id, own.id, 'project.history')
    FROM own CROSS JOIN LATERAL (
           SELECT l.account_id AS id FROM allowed l UNION SELECT pp.user_id FROM app.place_people(own.id) pp) x
    LEFT JOIN allowed a ON a.account_id = x.id
$$;

-- What the bases lead to that stays in a personal place, so that others will only learn that something is
-- hidden. As far as the acting account sees that place: of the others it must not learn.
CREATE FUNCTION app.handover_private_links(bases uuid[]) RETURNS TABLE (links integer, files integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH staying AS MATERIALIZED (
    SELECT v.id FROM app.places_with_permission('project.view') v (id)
     WHERE app.is_private_place(v.id) AND v.id <> ALL (bases)
  ), own AS MATERIALIZED (
    SELECT b.id FROM unnest(bases) AS b (id) WHERE app.may_hand_over(b.id)
  )
  SELECT ((SELECT count(*) FROM app.base_entry_link l
            WHERE l.base_id IN (SELECT o.id FROM own o)
              AND (l.target_base_id IN (SELECT s.id FROM staying s)
                OR l.target_project_id IN (SELECT s.id FROM staying s)
                OR l.target_page_id IN (SELECT g.id FROM app.page g
                                         WHERE g.deleted_at IS NULL AND g.place_id IN (SELECT s.id FROM staying s))
                OR l.target_task_id IN (SELECT tp.task_id FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id
                                         WHERE t.deleted_at IS NULL AND tp.grants
                                           AND tp.project_id IN (SELECT s.id FROM staying s))))
        -- What leads here from there, as far as a field here shows it.
        + (SELECT count(*) FROM app.base_entry_link l JOIN app.base_link k ON k.field_id = l.field_id
            WHERE k.target_field_id IS NOT NULL AND l.target_base_id IN (SELECT o.id FROM own o)
              AND l.base_id IN (SELECT s.id FROM staying s)))::integer,
         (SELECT count(*) FROM app.base_entry_file r JOIN app.file f ON f.id = r.file_id AND f.deleted_at IS NULL
           WHERE r.base_id IN (SELECT o.id FROM own o) AND f.place_id IN (SELECT s.id FROM staying s)
             AND NOT app.is_base_entry_gone(r.entry_id))::integer
$$;

-- As app.lock_handover, with the lock of formulas in front of the bases, as whoever changes fields takes them.
CREATE FUNCTION app.lock_base_handover(bases uuid[], managers uuid[], new_group uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  own CONSTANT uuid[] := ARRAY(SELECT b.id FROM unnest(bases) AS b (id) WHERE app.may_hand_over(b.id) ORDER BY b.id);
  ws CONSTANT uuid := (SELECT pl.workspace_id FROM app.place pl WHERE pl.id = own[1]);
BEGIN
  IF ws IS NULL THEN
    RETURN;
  END IF;
  IF new_group IS NOT NULL THEN
    PERFORM app.lock_group(new_group);
  END IF;
  PERFORM app.lock_place_members(b.id) FROM (SELECT unnest(own) AS id) b;
  -- FOR SHARE: the role in the workspace decides who may take a base over.
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = ws AND wm.user_id = ANY (managers) ORDER BY wm.user_id FOR SHARE;
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (managers) ORDER BY u.id FOR SHARE;
  PERFORM pg_advisory_xact_lock(hashtextextended('base_formula ' || ws, 0));
  PERFORM 1 FROM app.base b WHERE b.id = ANY (own) ORDER BY b.id FOR UPDATE;
END;
$$;

-- Hands the bases of one workspace over, all or none, under app.lock_base_handover. The operation tells why it
-- may not be, here it only fails.
CREATE FUNCTION app.hand_over_bases(bases uuid[], managers uuid[], new_group uuid, group_role uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT pl.workspace_id FROM app.place pl WHERE pl.id = bases[1]);
  may_create CONSTANT boolean := app.has_workspace_permission(ws, 'bases.create');
  readers jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(bases) AS b (id)
              WHERE NOT app.may_hand_over(b.id)
                 OR NOT EXISTS (SELECT 1 FROM app.place pl WHERE pl.id = b.id AND pl.workspace_id = ws AND pl.kind = 'base'))
     OR cardinality(managers) = 0
     OR EXISTS (SELECT 1 FROM unnest(managers) AS m (id)
                 WHERE m.id = app.acting_account() AND NOT may_create
                    OR NOT EXISTS (SELECT 1 FROM app.workspace_member wm JOIN app.auth_user u ON u.id = wm.user_id
                                    WHERE wm.workspace_id = ws AND wm.user_id = m.id
                                      AND u.locked_at IS NULL AND u.deleted_at IS NULL))
     OR NOT (may_create OR EXISTS (
       SELECT 1 FROM app.workspace_member wm
        WHERE wm.workspace_id = ws AND wm.user_id = ANY (managers)
          AND app.role_has_permission(wm.role_id, 'bases.create')))
     OR new_group IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM app.own_groups(ws) g WHERE g.id = new_group)
       OR group_role IS NULL
       OR EXISTS (SELECT 1 FROM app.role_permission rp
                   WHERE rp.role_id = group_role AND NOT app.role_has_permission(app.manager_role(), rp.permission)))
  THEN
    RAISE EXCEPTION 'may not hand over the bases' USING ERRCODE = 'insufficient_privilege';
  END IF;

  readers := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('base', b.id, 'account', a.id)), '[]')
      FROM unnest(bases) AS b (id)
     CROSS JOIN LATERAL (SELECT DISTINCT pp.user_id FROM app.place_people(b.id) pp) AS a (id)
     WHERE app.account_has_place_permission(a.id, b.id, 'project.view'));

  PERFORM set_config('buketz.hands_over', 'on', true);
  UPDATE app.place SET area_id = NULL WHERE id = ANY (bases);
  PERFORM set_config('buketz.hands_over', '', true);

  INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id, kind)
    SELECT b.id, ws, m.id, app.manager_role(), 'base'
      FROM unnest(bases) AS b (id) CROSS JOIN unnest(managers) AS m (id) ORDER BY b.id, m.id
    ON CONFLICT (place_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;
  IF new_group IS NOT NULL THEN
    INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible)
      SELECT b.id, ws, 'base', new_group, group_role, true FROM unnest(bases) AS b (id) ORDER BY b.id;
  END IF;
  -- The version counts in any case, as the area and the group are part of the base.
  UPDATE app.base b SET version = b.version + 1 WHERE b.id = ANY (bases);

  -- What fields of other bases read here was told of nobody while it was in the trash of a personal area.
  PERFORM app.append_changes(ws, s.place_id, 'base_field', 'upsert', array_agg(s.settled_id), array_agg(s.now_version))
     FROM app.settle_base_trash(ws) s WHERE s.now_version IS NOT NULL GROUP BY s.place_id;

  -- Whoever saw the base keeps it, but a token that leaves personal areas out sees it for the first time.
  PERFORM app.append_change(ws, g.base, 'base', g.base, 'access_gained', NULL, g.account)
     FROM (SELECT b.id AS base, a.id AS account
             FROM unnest(bases) AS b (id)
            CROSS JOIN LATERAL (
              SELECT pp.user_id AS id FROM app.place_people(b.id) pp
              UNION
              SELECT wm.user_id FROM app.workspace_member wm
               WHERE wm.workspace_id = ws AND app.role_has_permission(wm.role_id, 'places.manage')) a
            WHERE app.account_has_place_permission(a.id, b.id, 'project.view')
              AND (NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(readers) AS s (base uuid, account uuid)
                                WHERE s.base = b.id AND s.account = a.id)
                OR EXISTS (SELECT 1 FROM app.api_token k
                            WHERE k.user_id = a.id AND k.excludes_personal AND k.revoked_at IS NULL))
              -- The triggers of the memberships have told the others.
              AND NOT EXISTS (SELECT 1 FROM app.change c
                               WHERE c.account_id = a.id AND c.project_id = b.id AND c.kind = 'access_gained'
                                 AND c.created_at >= now())
            ORDER BY b.id, a.id) g;
  PERFORM app.append_change(ws, l.base, 'base', l.base, 'access_lost', NULL, l.account),
          pg_notify('buketz_access', l.account::text)
     FROM (SELECT s.base, s.account FROM jsonb_to_recordset(readers) AS s (base uuid, account uuid)
            WHERE NOT app.account_has_place_permission(s.account, s.base, 'project.view')
            ORDER BY s.base, s.account) l;
  PERFORM app.append_change(b.workspace_id, b.id, 'base', b.id, 'upsert', b.version, NULL)
     FROM (SELECT x.workspace_id, x.id, x.version FROM app.base x WHERE x.id = ANY (bases) ORDER BY x.id) b;
END;
$$;
