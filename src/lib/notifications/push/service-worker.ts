import { ICON_PATHS, NOTIFICATIONS_PATH } from "@/lib/auth/routes";

/**
 * The service worker, served at SERVICE_WORKER_PATH. It shows notifications and opens them, nothing
 * else: without a fetch handler it keeps no page. A browser that replaces its subscription is
 * noticed when the app is opened, see src/app/_ui/push-device.ts.
 */
export const SERVICE_WORKER = `"use strict";

self.addEventListener("install", () => self.skipWaiting());
// Takes over the open windows, which only then can be led somewhere.
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message;
  try {
    message = event.data.json();
  } catch {}
  const text = (value) => (typeof value === "string" ? value : "");
  const badge = message?.badge;
  // Every push has to show something, also one that cannot be read.
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(text(message?.title) || "Qatlas One", {
        body: text(message?.body) || "Es gibt etwas Neues.",
        tag: text(message?.id),
        icon: "${ICON_PATHS.small}",
        data: { url: text(message?.url) || "${NOTIFICATIONS_PATH}" },
      }),
      // Not every browser has it, and none of them needs it to show the message.
      Number.isSafeInteger(badge) && badge >= 0
        ? self.navigator?.setAppBadge?.(badge)?.catch(() => {})
        : undefined,
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    event.notification.data?.url ?? "${NOTIFICATIONS_PATH}",
    self.location.origin,
  );
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: "window" });
      if (open) {
        try {
          const focused = await open.focus();
          if (await focused.navigate(target.href)) return;
        } catch {}
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
`;
