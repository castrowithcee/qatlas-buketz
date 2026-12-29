/**
 * SQL of the strongest role of an account in a place, own, through a group, as its lead or as the
 * owner of the personal area that it is or lies in, as one row of id and name or none. For display: rights add up, so checks
 * ask the database for a permission instead. Both arguments are SQL expressions.
 */
export const strongestRoleSql = (place: string, account: string) =>
  `SELECT r.id, r.name FROM role r
    WHERE r.id IN (SELECT pm.role_id FROM place_member pm
                    WHERE pm.place_id = ${place} AND pm.user_id = ${account}
                   UNION ALL
                   SELECT pg.role_id FROM place_group pg
                     JOIN account_group_member gm ON gm.group_id = pg.group_id
                    WHERE pg.place_id = ${place} AND gm.user_id = ${account}
                   UNION ALL
                   SELECT app.manager_role() FROM place_group pg
                     JOIN account_group_member gm ON gm.group_id = pg.group_id
                    WHERE pg.place_id = ${place} AND gm.user_id = ${account}
                      AND pg.responsible AND gm.lead
                   UNION ALL
                   SELECT app.manager_role() FROM place pl
                    WHERE pl.id = ${place} AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
                      AND app.area_owner(pl.id) = ${account})
    ORDER BY (SELECT count(*) FROM role_permission rp WHERE rp.role_id = r.id) DESC,
             lower(r.name), r.id
    LIMIT 1`;

/**
 * SQL of the role "r" where roles are offered: its columns, and the order, the one with the fewest
 * permissions first and a predefined one before an own one that has as many.
 */
export const OFFERED_ROLE_COLUMNS = `r.id, r.name,
       (SELECT COALESCE(json_agg(rp.permission), '[]') FROM role_permission rp WHERE rp.role_id = r.id) AS permissions`;
export const OFFERED_ROLE_ORDER = `(SELECT count(*) FROM role_permission rp WHERE rp.role_id = r.id),
       r.workspace_id IS NOT NULL, lower(r.name), r.id`;

/** The address of the account "u" for whoever manages what it has access to. A guest who does learns none. */
export const EMAIL_SQL = (workspaceId: string) =>
  `CASE WHEN app.is_full_member(${workspaceId}, app.acting_account()) THEN u.email END`;

/**
 * SQL telling whether the workspace_member "wm" is a guest. A label for lists and confirmations,
 * not an access check. An agent of the workspace holds the role of a guest, but is none.
 */
export const EXTERNAL_SQL = `EXISTS (SELECT 1 FROM role wr WHERE wr.id = wm.role_id
                                AND wr.workspace_id IS NULL AND wr.key = 'guest'
                                AND NOT app.is_agent_account(wm.user_id))`;
