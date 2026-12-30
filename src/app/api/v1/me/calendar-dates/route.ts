import { calendarDatesQuerySchema } from "@/lib/api/endpoints/kalender";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { readOtherCalendarDates } from "@/lib/calendars/other";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ request, auth }) =>
  Response.json(
    await readOtherCalendarDates(
      auth.actor,
      parseQuery(calendarDatesQuerySchema, new URL(request.url)),
    ),
  ),
);
