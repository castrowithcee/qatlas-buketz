import { URL_MAX_LENGTH } from "./protocol";

// The fetcher connects to these ports only. URL drops the default port of the scheme.
const PORTS = new Set(["", "80", "443"]);

/** The address as stored, without fragment; null for what is never fetched. */
export function normalizeLinkUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  url.hash = "";
  return (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    PORTS.has(url.port) &&
    url.href.length <= URL_MAX_LENGTH
    ? url.href
    : null;
}
