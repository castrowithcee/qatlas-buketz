/** What a browser gets of an HTML file that it shows as a page. Without a parser: the content is hostile. */
import { contentDisposition } from "./rules";

/**
 * The headers of such a page: an origin of its own, no script, and nothing but what stands in the
 * file. Only a page of `origin` may frame it.
 */
export const htmlPageHeaders = (
  name: string,
  origin: string,
): Record<string, string> => ({
  // Without the charset a browser guesses one, and the same bytes hold other tags.
  "Content-Type": "text/html; charset=utf-8",
  "Content-Disposition": contentDisposition("inline", name),
  "Content-Security-Policy": [
    "sandbox",
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origin}`,
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "private, no-store",
  // The policy above says nothing about connections that ask for nothing yet.
  "X-DNS-Prefetch-Control": "off",
  "Connection-Allowlist": "()",
});

/** All a browser knows, also those that a frame of another origin does not get anyway. */
const NO_FEATURES = [
  "accelerometer",
  "ambient-light-sensor",
  "attribution-reporting",
  "autoplay",
  "bluetooth",
  "browsing-topics",
  "camera",
  "captured-surface-control",
  "clipboard-read",
  "clipboard-write",
  "compute-pressure",
  "cross-origin-isolated",
  "deferred-fetch",
  "deferred-fetch-minimal",
  "display-capture",
  "encrypted-media",
  "focus-without-user-activation",
  "fullscreen",
  "gamepad",
  "geolocation",
  "gyroscope",
  "hid",
  "identity-credentials-get",
  "idle-detection",
  "join-ad-interest-group",
  "keyboard-map",
  "language-detector",
  "language-model",
  "local-fonts",
  "local-network",
  "local-network-access",
  "loopback-network",
  "magnetometer",
  "microphone",
  "midi",
  "on-device-speech-recognition",
  "otp-credentials",
  "payment",
  "picture-in-picture",
  "private-state-token-issuance",
  "private-state-token-redemption",
  "publickey-credentials-create",
  "publickey-credentials-get",
  "rewriter",
  "run-ad-auction",
  "screen-wake-lock",
  "serial",
  "shared-storage",
  "shared-storage-select-url",
  "speaker-selection",
  "storage-access",
  "summarizer",
  "sync-xhr",
  "translator",
  "unload",
  "usb",
  "web-share",
  "window-management",
  "writer",
  "xr-spatial-tracking",
]
  .map((feature) => `${feature}=()`)
  .join(", ");

/**
 * The headers of an HTML file that runs with its scripts, for the second domain alone: an origin of
 * its own, nothing but what stands in the file, and no way out. Only a page of `origin` may frame it.
 */
export const htmlRunHeaders = (
  name: string,
  origin: string,
): Record<string, string> => ({
  "Content-Type": "text/html; charset=utf-8",
  "Content-Disposition": contentDisposition("inline", name),
  "Content-Security-Policy": [
    "sandbox allow-scripts",
    "default-src 'none'",
    "script-src 'unsafe-inline' data:",
    "style-src 'unsafe-inline' data:",
    // A script can make the content of a blob, but nothing of it runs or loads anything as one of these.
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origin}`,
    "webrtc 'block'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-DNS-Prefetch-Control": "off",
  // Also for what the policy does not cover, such as connections made ahead. Only Chromium knows it.
  "Connection-Allowlist": "();webrtc=block",
  "Permissions-Policy": NO_FEATURES,
  "Cross-Origin-Resource-Policy": "same-origin",
});

/**
 * Browsers connect, or load a page ahead with its cookies, for <link> and <meta> whatever the policy
 * says, and <iframe srcdoc> can hold both. Some connect to where a link leads before the sandbox
 * stops the click, so every link stays in the file, and nothing may animate it to lead elsewhere.
 * Tags and attributes need their names in plain letters, so without them there are none. The names
 * taken instead are parsed the same way, but do nothing.
 */
const withoutWays = (html: string) =>
  html
    .replace(/<(?:link|meta|base)(?=[\s/>])/gi, "<basefont")
    .replace(/<(\/?)iframe(?=[\s/>])/gi, "<$1noembed")
    .replace(/<(\/?)(animate(?:color)?|set)(?=[\s/>])/gi, "<$1x-$2")
    // The lookahead takes the quote for good, otherwise the # could land in front of it.
    .replace(
      /href(?=([\t\n\f\r ]*=[\t\n\f\r ]*["']?))\1(?!#|data:image\/)/gi,
      "$&#",
    );
/** What at the end of a part may go on in the next one as something of the above. */
const OPEN_END =
  /(?:<[^<]{0,13}|hr?e?|href[\t\n\f\r ]*(?:=[\t\n\f\r ]*["']?[a-z:]{0,10})?)$/i;

/** The content of an HTML file as UTF-8, without what makes a browser connect to somewhere. */
export async function* withoutConnections(
  content: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  // Browsers do not agree on where they leave a NUL out, which could join a name.
  const read = (chunk?: Uint8Array) =>
    decoder.decode(chunk, { stream: chunk !== undefined }).replaceAll("\0", "");
  let rest = "";
  for await (const chunk of content) {
    rest += read(chunk);
    const end = OPEN_END.exec(rest)?.index ?? rest.length;
    yield encoder.encode(withoutWays(rest.slice(0, end)));
    rest = rest.slice(end);
    // Only spaces around the = of an attribute get that long, and one says the same.
    if (rest.length > 100) rest = rest.replace(/[\t\n\f\r ]+/g, " ");
  }
  yield encoder.encode(withoutWays(rest + read()));
}

/** What of the file is missing where it is shown without scripts and without the network. */
export type HtmlMissing = { scripts: boolean; loaded: boolean };

// The text is hostile and long, so none of them may go over the same characters twice.
const TAG = /<(?:!--|([a-z][^\s/>]*))/g;
const ATTRIBUTE =
  /[\s/]*([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"?|'([^']*)'?|([^\s>"'][^\s>]*)?))?/y;
/** What stands in them is no tag. */
const RAW = /^(?:script|style|textarea|title)$/;
/** An element and its attribute that names something to load. */
const LOADING =
  /^(?:(?:img|input|frame|video|audio|source|embed|track) src|(?:img|source) srcset|video poster|object data|(?:image|use|feimage) (?:xlink:)?href|\S+ background)$/;
const CSS_LOADING =
  /@import\s*(?:url|["'])|url\((?=(\s*(?:["']|&quot;|&#39;)?))\1(?!data:|[#)"'&\s])/;

/** Only what is certain by a look at the text. A mere link is nothing that is loaded. */
export function findMissing(html: string): HtmlMissing {
  const text = html.toLowerCase();
  const missing = { scripts: false, loaded: false };
  let at = 0;
  const upTo = (mark: string) => {
    const end = text.indexOf(mark, at);
    return end < 0 ? text.length : end;
  };
  for (;;) {
    TAG.lastIndex = at;
    const tag = TAG.exec(text);
    if (!tag) return missing;
    at = TAG.lastIndex;
    const name = tag[1];
    if (!name) {
      at = upTo("-->");
      continue;
    }
    let runs = name === "script";
    if (name === "iframe") missing.loaded = true;
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      const found = ATTRIBUTE.exec(text);
      if (!found) break;
      at = ATTRIBUTE.lastIndex;
      const attribute = found[1]!;
      const value = (found[2] ?? found[3] ?? found[4] ?? "").trim();
      if (!value) continue;
      if (/^on[a-z]/.test(attribute) || value.startsWith("javascript:")) {
        missing.scripts = true;
      }
      if (name === "script" && attribute === "type") {
        runs = value === "module" || /(?:java|ecma)script/.test(value);
      }
      if (
        (LOADING.test(`${name} ${attribute}`) && !/^(?:#|data:)/.test(value)) ||
        (name === "link" && attribute === "rel" && /stylesheet/.test(value)) ||
        (attribute === "style" && CSS_LOADING.test(value))
      ) {
        missing.loaded = true;
      }
    }
    if (runs) missing.scripts = true;
    if (!RAW.test(name)) continue;
    const start = at;
    at = upTo(`</${name}`);
    if (name === "style" && CSS_LOADING.test(text.slice(start, at))) {
      missing.loaded = true;
    }
  }
}
