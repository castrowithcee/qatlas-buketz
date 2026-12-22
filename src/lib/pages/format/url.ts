/** Used by the format check, the converters and every output of a page. */

/** http, https, mailto, tel or a path of this instance. */
export function isAllowedUrl(url: unknown): url is string {
  // Browsers drop or rewrite these, so a harmless looking address turns into another one.
  if (typeof url !== "string" || /[\s\p{Cc}\\]/u.test(url)) return false;
  if (!url.isWellFormed()) return false;
  // With whitespace and backslashes gone, only a second slash leads to another host.
  if (url.startsWith("/")) return !url.startsWith("//");
  if (/^(mailto|tel):./i.test(url)) return URL.canParse(url);
  return /^https?:\/\/[^/]/i.test(url) && URL.canParse(url);
}
