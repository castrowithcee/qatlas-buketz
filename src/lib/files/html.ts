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

/**
 * Browsers connect, or load a page ahead with its cookies, for <link> and <meta> whatever the policy
 * says, and <iframe srcdoc> can hold both. A tag needs its name in plain letters, so without them
 * there is none. The names taken instead are parsed the same way, but do nothing.
 */
const withoutTags = (html: string) =>
  html
    .replace(/<(?:link|meta)(?=[\s/>])/gi, "<basefont")
    .replace(/<(\/?)iframe(?=[\s/>])/gi, "<$1noembed");
/** The longest of these tags with the character after it. */
const TAG_LENGTH = "</iframe>".length;

/** The content of an HTML file as UTF-8, without what makes a browser connect to somewhere. */
export async function* withoutConnections(
  content: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let rest = "";
  for await (const chunk of content) {
    rest += decoder.decode(chunk, { stream: true });
    // A tag that is cut in two waits for the rest of its name.
    const last = rest.lastIndexOf("<");
    const end =
      last >= 0 && rest.length - last < TAG_LENGTH ? last : rest.length;
    yield encoder.encode(withoutTags(rest.slice(0, end)));
    rest = rest.slice(end);
  }
  yield encoder.encode(withoutTags(rest + decoder.decode()));
}

/** What of the file is missing where it is shown without scripts and without the network. */
export type HtmlMissing = { scripts: boolean; loaded: boolean };

/** The text without everything between the marks, in one pass whatever stands in it. */
function without(text: string, open: string, close: string): string {
  let left = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    if (start < 0) return left + text.slice(at);
    left += text.slice(at, start);
    const end = text.indexOf(close, start + open.length);
    if (end < 0) return left;
    at = end + close.length;
  }
}

// None of them may go over the same characters twice: the text is hostile and long.
const SCRIPT =
  /<script(?=[\s/>])(?![^<>]*\stype\s*=\s*["']?application\/(?:ld\+)?json)|<[a-z][^<>]*\son[a-z]+\s*=/;
const LOADED =
  /<iframe[\s/>]|<link\s[^<>]*\bstylesheet\b|<(?:img|frame|video|audio|source|embed|track)\s(?:[^<>]*\s)?(?:src|poster)\s*=\s*["']?(?!data:|["'#\s>])|@import\s+(?:url|["'])|url\(\s*["']?(?:https?:)?\/\//;

/** Only what is certain by a look at the text. A mere link is nothing that is loaded. */
export function findMissing(html: string): HtmlMissing {
  const text = without(html.toLowerCase(), "<!--", "-->");
  return {
    scripts: SCRIPT.test(text),
    loaded: LOADED.test(without(text, "<script", "</script")),
  };
}
