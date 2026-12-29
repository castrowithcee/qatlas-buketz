/** The review of a page `p` as JSON, null for a page that nobody is to check. */
export const pageReviewSql = `(
  SELECT json_build_object(
           'version', r.version, 'days', r.days, 'dueOn', to_char(r.due_on, 'YYYY-MM-DD'),
           'isDue', COALESCE(r.due_on <= x.today, false),
           'responsible', (SELECT json_build_object('id', u.id, 'name', u.name, 'hasAccess', x.sees)
                             FROM auth_user u WHERE u.id = r.responsible_id))
    FROM page_review r CROSS JOIN LATERAL app.page_reviewer(r.page_id, r.responsible_id) x
   WHERE r.page_id = p.id AND r.due_on IS NOT NULL)`;
