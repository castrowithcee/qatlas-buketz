-- The worker deletes finished jobs by age and must not read the others for that.
CREATE INDEX job_done_idx ON app.job (finished_at) WHERE status = 'done';
