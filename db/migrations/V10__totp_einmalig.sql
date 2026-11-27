-- Time step of the TOTP code last accepted for the account. A code counts once: the app accepts a
-- code only for a step greater than this value, claimed with one conditional UPDATE so that two
-- concurrent requests with the same code cannot both pass. Better Auth ignores the extra column.
ALTER TABLE app.auth_two_factor ADD COLUMN last_used_step bigint;
