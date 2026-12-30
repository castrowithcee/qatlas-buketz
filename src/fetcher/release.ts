/** The newest release of Qatlas One. The address is fixed, so that this is no way to fetch any other. */
import { RELEASE_LIMITS, type WireRelease } from "@/lib/link-previews/protocol";
import { FetchError } from "./error";
import type { PreviewOptions } from "./preview";
import { fetchResource } from "./request";

export const RELEASE_URL =
  "https://api.github.com/repos/castrowithcee/qatlas-one/releases/latest";

export async function fetchRelease(
  options: PreviewOptions,
  /** Only tests name another one. */
  address = RELEASE_URL,
): Promise<WireRelease> {
  try {
    const resource = await fetchResource(
      address,
      {
        accept: "application/vnd.github+json",
        maxBytes: options.maxPageBytes,
        signal: AbortSignal.timeout(options.totalTimeoutMs),
        compressed: false,
        sameOrigin: true,
      },
      { ...options, exceptions: new Set() },
    );
    if (!resource.truncated) {
      const release = JSON.parse(resource.data.toString("utf8")) as {
        tag_name?: unknown;
        body?: unknown;
      } | null;
      if (typeof release?.tag_name === "string") {
        return {
          status: "ok",
          tag: release.tag_name.slice(0, RELEASE_LIMITS.tag),
          body:
            typeof release.body === "string"
              ? release.body.slice(0, RELEASE_LIMITS.body)
              : "",
        };
      }
    }
    return { status: "unavailable", reason: "bad-response" };
  } catch (error) {
    if (error instanceof FetchError) {
      return { status: "unavailable", reason: error.reason };
    }
    if (error instanceof SyntaxError) {
      return { status: "unavailable", reason: "bad-response" };
    }
    throw error;
  }
}
