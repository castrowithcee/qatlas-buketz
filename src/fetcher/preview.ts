/** An address in, a preview or the reason why there is none out. */
import {
  detectContentType,
  INLINE_CONTENT_TYPES,
  SNIFFED_BYTES,
} from "@/lib/files/rules";
import {
  ICON_MAX_BYTES,
  IMAGE_MAX_BYTES,
  type WireAsset,
  type WirePreview,
} from "@/lib/link-previews/protocol";
import { FetchError } from "./error";
import { readMetadata } from "./html";
import { DEFAULT_NETWORK, fetchResource, type Network } from "./request";

export type PreviewOptions = Network & {
  totalTimeoutMs: number;
  maxPageBytes: number;
};

export const DEFAULT_OPTIONS: PreviewOptions = {
  ...DEFAULT_NETWORK,
  totalTimeoutMs: 10_000,
  // Enough for the head of large pages; what follows is cut off.
  maxPageBytes: 1024 * 1024,
};

const MAX_ICON_REQUESTS = 3;
const HTML_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i;

/** The image at the address, null for anything that is not one of the allowed formats. */
async function fetchImage(
  address: string | null,
  base: URL,
  maxBytes: number,
  signal: AbortSignal,
  options: PreviewOptions,
): Promise<WireAsset | null> {
  if (address === null || signal.aborted) return null;
  try {
    const resource = await fetchResource(
      new URL(address, base).href,
      {
        accept: "image/png,image/jpeg,image/gif,image/webp",
        maxBytes,
        signal,
      },
      options,
    );
    if (resource.truncated) return null;
    const contentType = detectContentType(
      resource.data.subarray(0, SNIFFED_BYTES),
    );
    return INLINE_CONTENT_TYPES.has(contentType)
      ? { contentType, data: resource.data.toString("base64") }
      : null;
  } catch {
    // A missing picture does not cost the preview.
    return null;
  }
}

export async function fetchPreview(
  address: string,
  options: PreviewOptions = DEFAULT_OPTIONS,
): Promise<WirePreview & { host?: string }> {
  const signal = AbortSignal.timeout(options.totalTimeoutMs);
  try {
    const page = await fetchResource(
      address,
      {
        accept: "text/html,application/xhtml+xml",
        maxBytes: options.maxPageBytes,
        signal,
        wants: (type) => HTML_TYPE.test(type),
      },
      options,
    );
    const metadata = readMetadata(page.data, page.contentType);
    let base = page.url;
    try {
      if (metadata.base !== null) base = new URL(metadata.base, page.url);
    } catch {
      // An unusable <base> is ignored.
    }

    const image = await fetchImage(
      metadata.image,
      base,
      IMAGE_MAX_BYTES,
      signal,
      options,
    );
    let icon: WireAsset | null = null;
    const candidates = [
      ...metadata.icons.slice(0, MAX_ICON_REQUESTS - 1),
      new URL("/favicon.ico", page.url).href,
    ];
    for (const candidate of candidates) {
      icon = await fetchImage(candidate, base, ICON_MAX_BYTES, signal, options);
      if (icon) break;
    }

    const { title, description, siteName } = metadata;
    if (!title && !description && !image) {
      return { status: "unavailable", reason: "no-metadata" };
    }
    return { status: "ok", title, description, siteName, image, icon };
  } catch (error) {
    if (!(error instanceof FetchError)) throw error;
    return { status: "unavailable", reason: error.reason, host: error.host };
  }
}
