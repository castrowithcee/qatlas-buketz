-- Job queue (claimed with FOR UPDATE SKIP LOCKED) and the worker's liveness signal.
-- Both tables get DML for the runtime role through the default privileges from V1.

CREATE TABLE app.job (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type         text        NOT NULL,
  payload      jsonb       NOT NULL DEFAULT '{}',
  status       text        NOT NULL DEFAULT 'queued'
               CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts     integer     NOT NULL DEFAULT 0,
  max_attempts integer     NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  run_at       timestamptz NOT NULL DEFAULT now(),
  locked_at    timestamptz,
  locked_by    text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);

-- Serves the claim query and the later queue-age metric (oldest queued job).
CREATE INDEX job_claimable_idx ON app.job (run_at, id) WHERE status IN ('queued', 'running');

-- One row per worker process; health reads the newest beat, using the database clock only.
CREATE TABLE app.worker_heartbeat (
  worker_id text        PRIMARY KEY,
  beat_at   timestamptz NOT NULL DEFAULT now()
);
