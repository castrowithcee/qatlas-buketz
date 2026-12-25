-- The log is filtered by kind and by time; without these a rare kind or an old range reads it all.
CREATE INDEX account_event_action_idx ON app.account_event (action, id DESC);
CREATE INDEX account_event_created_at_idx ON app.account_event (created_at);
