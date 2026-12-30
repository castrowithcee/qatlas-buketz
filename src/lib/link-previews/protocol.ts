/** What the worker and the fetcher service agree on. No dependencies: both bundle it. */

export const FETCHER_PORT = 8080;
export const URL_MAX_LENGTH = 2048;

export const TEXT_LIMITS = {
  title: 300,
  description: 1000,
  siteName: 100,
} as const;

export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const ICON_MAX_BYTES = 256 * 1024;

/** Why a page is not available. All of them are final. */
export const UNAVAILABLE_REASONS = [
  "invalid-url",
  "blocked-address",
  "dns-failed",
  "connect-failed",
  "tls-failed",
  "timeout",
  "too-many-redirects",
  "http-error",
  "not-html",
  "bad-response",
  "no-metadata",
] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

export type WireAsset = { contentType: string; data: string };

/** The body of a 200 answer to POST /preview; asset data is base64. */
export type WirePreview =
  | {
      status: "ok";
      title: string | null;
      description: string | null;
      siteName: string | null;
      image: WireAsset | null;
      icon: WireAsset | null;
    }
  | { status: "unavailable"; reason: UnavailableReason };

/** The newest release as GitHub tells it, both texts untrusted. */
export type WireRelease =
  | { status: "ok"; tag: string; body: string }
  | { status: "unavailable"; reason: UnavailableReason };

export const RELEASE_LIMITS = { tag: 100, body: 64 * 1024 };

/** Why a calendar is not available. Whether a name is unknown or leads into a private network is not told. */
export const CALENDAR_FETCH_REASONS = [
  "unreachable",
  "insecure",
  "timeout",
  "too-many-redirects",
  "http-error",
  "too-large",
  "bad-response",
] as const;
export type CalendarFetchReason = (typeof CALENDAR_FETCH_REASONS)[number];

/** A 200 answer to POST /calendar is this, or the calendar itself with CALENDAR_TYPE. */
export type WireCalendarRefusal = {
  status: "unavailable";
  reason: CalendarFetchReason;
};
export const CALENDAR_TYPE = "text/calendar";
export const MAX_CALENDAR_BYTES = 5 * 1024 * 1024;
