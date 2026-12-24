import { getSessionActor } from "@/lib/auth/access";
import { NOTIFICATIONS_PATH } from "@/lib/auth/routes";
import { getNotification, markNotificationRead } from "@/lib/notifications";
import {
  isReadWithComment,
  notificationTarget,
} from "@/lib/notifications/text";

export const dynamic = "force-dynamic";

/** What browsers and Next.js say when they load something that nobody has opened yet. */
const isPrefetch = (headers: Headers) =>
  headers.has("next-router-prefetch") ||
  ["sec-purpose", "purpose", "x-moz"].some((name) =>
    headers.get(name)?.includes("prefetch"),
  );

/** Opened from a phone: marks the notification as read and leads to what it is about. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ notificationId: string }> },
) {
  // Refused, so that the browser asks again once somebody opens it.
  if (isPrefetch(request.headers)) return new Response(null, { status: 503 });
  const actor = await getSessionActor(request.headers);
  const { notificationId } = await params;
  const found = actor && (await getNotification(actor, notificationId));
  // A mention in the comment of a task is marked once that is shown, as when it is opened in the app.
  if (found && !isReadWithComment(found)) {
    await markNotificationRead(actor, found.id);
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: found ? notificationTarget(found) : NOTIFICATIONS_PATH,
    },
  });
}
