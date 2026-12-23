/** SQL for what the acting account sees of a file. Without imports, src/lib/tasks uses it as well. */

/**
 * The file f with the version v that is the current one for the acting account: the released one
 * that everybody sees, or its own upload after that while the result of the virus scan is pending.
 */
export const FILE_WITH_VERSION = `file f CROSS JOIN LATERAL (
    SELECT x.* FROM file_version x
     WHERE x.file_id = f.id
       AND (x.number = f.version
         OR (x.scan_state = 'pending' AND x.created_by = app.acting_account()))
     ORDER BY x.number DESC LIMIT 1) v`;

/**
 * State of the virus scan. unscanned is usable, but not known to be clean: the scanner could not
 * look inside, has not seen it yet or is turned off.
 */
export type ScanStatus = "pending" | "clean" | "unscanned" | "blocked";

/** Why an upload of the acting account is blocked. */
export type Finding = { version: number; name: string; threat: string };

/** The newest blocked upload of the acting account, until a newer version takes its place. */
export const FINDING_SQL = `(
    SELECT json_build_object('version', b.number, 'name', b.name, 'threat', b.threat)
      FROM file_version b
     WHERE b.file_id = f.id AND b.scan_state = 'blocked'
       AND b.created_by = app.acting_account() AND b.number >= v.number
     ORDER BY b.number DESC LIMIT 1)`;
