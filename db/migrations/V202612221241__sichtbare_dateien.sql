-- Files are read through the set of visible places, like documents (app.places_with_permission).

ALTER POLICY file_select ON app.file
  USING (project_id IN (SELECT app.places_with_permission('project.view')));
ALTER POLICY file_version_select ON app.file_version
  USING (EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = file_id
       AND (f.version = number
         OR f.project_id IN (SELECT app.places_with_permission('project.edit')))));
