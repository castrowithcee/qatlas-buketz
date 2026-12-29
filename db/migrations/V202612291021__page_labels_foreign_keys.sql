-- From here on the labels of a page go with it. What is there already is checked by the next migration, without the lock
-- on app.page that this one needs.

ALTER TABLE app.page_label
  ADD CONSTRAINT page_label_page_fkey FOREIGN KEY (page_id, workspace_id)
    REFERENCES app.page (id, workspace_id) ON DELETE CASCADE NOT VALID,
  ADD CONSTRAINT page_label_label_fkey FOREIGN KEY (label_id, workspace_id)
    REFERENCES app.label (id, workspace_id) ON DELETE CASCADE NOT VALID;
