/** A foreign calendar. Its address is a secret, also the host and where a redirect leads, so nothing of it is told. */
import {
  CALENDAR_TYPE,
  MAX_CALENDAR_BYTES,
  type CalendarFetchReason,
  type UnavailableReason,
} from "@/lib/link-previews/protocol";
import { FetchError } from "./error";
import type { PreviewOptions } from "./preview";
import { fetchResource } from "./request";

const MAX_REDIRECTS = 3;

const REASONS: Partial<Record<UnavailableReason, CalendarFetchReason>> = {
  "tls-failed": "insecure",
  timeout: "timeout",
  "too-many-redirects": "too-many-redirects",
  "http-error": "http-error",
  "bad-response": "bad-response",
};

export type FetchedCalendar =
  | { status: "ok"; data: Buffer }
  | { status: "unavailable"; reason: CalendarFetchReason };

export async function fetchCalendar(
  address: string,
  options: PreviewOptions,
): Promise<FetchedCalendar> {
  try {
    const { data, truncated } = await fetchResource(
      address,
      {
        accept: CALENDAR_TYPE,
        maxBytes: MAX_CALENDAR_BYTES,
        signal: AbortSignal.timeout(options.totalTimeoutMs),
        secure: true,
      },
      { ...options, maxRedirects: MAX_REDIRECTS },
    );
    return truncated
      ? { status: "unavailable", reason: "too-large" }
      : { status: "ok", data };
  } catch (error) {
    if (!(error instanceof FetchError)) throw error;
    return {
      status: "unavailable",
      reason: REASONS[error.reason] ?? "unreachable",
    };
  }
}
