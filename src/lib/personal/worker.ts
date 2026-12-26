import { query } from "@/lib/db";

/** Tells the owners a week before the area of a former member is deleted. Only without an acting account. */
export async function tendDepartures(): Promise<void> {
  await query("SELECT app.tend_departures()");
}
