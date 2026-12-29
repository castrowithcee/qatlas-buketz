/** What no page of the app uses. Left out are the clipboard, full screen and what the player of a video offers. */
const UNUSED_FEATURES = [
  "accelerometer",
  "bluetooth",
  "browsing-topics",
  "camera",
  "display-capture",
  "geolocation",
  "gyroscope",
  "hid",
  "idle-detection",
  "local-fonts",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "publickey-credentials-create",
  "publickey-credentials-get",
  "screen-wake-lock",
  "serial",
  "usb",
  "window-management",
  "xr-spatial-tracking",
];

/**
 * On every answer. Next.js does not let a handler change one of them, only the proxy, so they are as strict as the
 * strictest answer needs. Also read by next.config.ts, so without imports.
 */
export const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": UNUSED_FEATURES.map((name) => `${name}=()`).join(", "),
};
