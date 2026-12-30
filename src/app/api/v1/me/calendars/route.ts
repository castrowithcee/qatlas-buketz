import { otherCalendarCreateSchema } from "@/lib/api/endpoints/kalender";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { addOtherCalendar, listOtherCalendars } from "@/lib/calendars/other";
import { MAX_OTHER_CALENDARS } from "@/lib/calendars/other-rules";
import { calendarSyncsLimited } from "./limited";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth }) =>
  Response.json({ data: await listOtherCalendars(auth.actor) }),
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth }) => {
    const input = await parseBody(otherCalendarCreateSchema, request);
    const result = await addOtherCalendar(auth.actor, input);
    switch (result.status) {
      case "added":
        return Response.json(result.calendar, { status: 201 });
      case "invalid":
        // Never with the address in it.
        throw errors.invalidRequest(
          result.field === "address"
            ? "Expected the address of a calendar with https or webcal, without a user name, a password or a port."
            : `Invalid '${result.field}'.`,
          result.field,
        );
      case "exists":
        throw errors.conflict(
          "The account has this calendar already.",
          "address",
          "Use the calendar that is there.",
        );
      case "limit_reached":
        throw errors.conflict(
          `The account has ${MAX_OTHER_CALENDARS} calendars already.`,
          undefined,
          "Remove one that is no longer used.",
        );
      case "limited":
        throw calendarSyncsLimited(result.retryAfter);
    }
  },
);
