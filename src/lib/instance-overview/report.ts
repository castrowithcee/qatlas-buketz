import { query } from "@/lib/db";
import { pingFetcher } from "@/lib/link-previews/fetcher-client";
import { pingReader } from "@/lib/reader/client";

/** For the worker, the only one that reaches these two. */
export async function reportServices(): Promise<void> {
  await Promise.all(
    [
      { service: "reader", ping: pingReader },
      { service: "fetcher", ping: pingFetcher },
    ].map(async ({ service, ping }) =>
      query(
        `INSERT INTO service_check (service, reachable) VALUES ($1, $2)
         ON CONFLICT (service) DO UPDATE SET reachable = excluded.reachable, checked_at = now()`,
        [service, await ping()],
      ),
    ),
  );
}
