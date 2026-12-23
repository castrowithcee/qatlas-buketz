import type { UnavailableReason } from "@/lib/link-previews/protocol";

/** Carries the reason and at most the host name, never the path, the query or a cause. */
export class FetchError extends Error {
  constructor(
    readonly reason: UnavailableReason,
    readonly host?: string,
  ) {
    super(reason);
    this.name = "FetchError";
  }
}
