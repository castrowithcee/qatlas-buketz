-- Teamspaces are read through the set of visible places, like projects (app.places_with_permission).
ALTER POLICY teamspace_select ON app.teamspace
  USING (id IN (SELECT app.places_with_permission('project.view')));
