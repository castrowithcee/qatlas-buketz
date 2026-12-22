-- Health counts the jobs that failed for good, which must not read the finished ones.
CREATE INDEX job_failed_idx ON app.job (id) WHERE status = 'failed';
