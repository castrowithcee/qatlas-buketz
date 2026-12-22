/**
 * Response headers for HTML of a page. The sandbox allows no scripts, forms or popups. It keeps the origin,
 * because from an opaque one the session cookie would not go along with the images of this instance.
 */
export const PAGE_HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-same-origin",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;
