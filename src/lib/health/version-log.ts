import { query } from "@/lib/db";
import { appVersion } from "./version";

/** For the worker: puts it into the log of the instance when another version runs than before. */
export async function recordVersion(): Promise<void> {
  await query("SELECT app.record_version($1)", [appVersion()]);
}
