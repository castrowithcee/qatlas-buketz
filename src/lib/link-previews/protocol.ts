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
