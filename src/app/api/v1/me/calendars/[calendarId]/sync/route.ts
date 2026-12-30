import { otherCalendarParamsSchema } from "@/lib/api/endpoints/kalender";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { syncOtherCalendar } from "@/lib/calendars/other";
import { calendarSyncsLimited } from "../../limited";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { calendarId } = parseInput(
      otherCalendarParamsSchema,
      params,
      "parameter",
    );
    const result = await syncOtherCalendar(auth.actor, calendarId);
    if (result.status === "not_found") throw errors.notFound();
    if (result.status === "limited") {
      throw calendarSyncsLimited(result.retryAfter);
    }
    return Response.json(result.calendar);
  },
);
