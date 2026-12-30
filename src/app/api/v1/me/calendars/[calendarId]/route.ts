import {
  otherCalendarChangeSchema,
  otherCalendarParamsSchema,
} from "@/lib/api/endpoints/kalender";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeOtherCalendar,
  removeOtherCalendar,
} from "@/lib/calendars/other";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { calendarId } = parseInput(
      otherCalendarParamsSchema,
      params,
      "parameter",
    );
    const change = await parseBody(otherCalendarChangeSchema, request);
    const result = await changeOtherCalendar(auth.actor, calendarId, change);
    if (result.status === "not_found") throw errors.notFound();
    if (result.status === "invalid") {
      throw errors.invalidRequest(`Invalid '${result.field}'.`, result.field);
    }
    return Response.json(result.calendar);
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { calendarId } = parseInput(
      otherCalendarParamsSchema,
      params,
      "parameter",
    );
    if (!(await removeOtherCalendar(auth.actor, calendarId))) {
      throw errors.notFound();
    }
    return new Response(null, { status: 204 });
  },
);
