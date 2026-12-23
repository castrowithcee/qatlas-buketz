/**
 * The metadata in the head of a page. Only the parse5 tokenizer, no tree: that stays linear on
 * hostile markup.
 */
import { Tokenizer, TokenizerMode, type TokenHandler } from "parse5";
import { TEXT_LIMITS } from "@/lib/link-previews/protocol";

export type PageMetadata = {
  title: string | null;
  description: string | null;
  siteName: string | null;
  /** As written in the page, to be resolved against base and the final address. */
  image: string | null;
  icons: string[];
  base: string | null;
};

const CHARSET = /charset\s*=\s*["']?\s*([\w.:-]+)/i;

function decode(data: Buffer, contentType: string): string {
  const bom =
    data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf
      ? "utf-8"
      : data[0] === 0xfe && data[1] === 0xff
        ? "utf-16be"
        : data[0] === 0xff && data[1] === 0xfe
          ? "utf-16le"
          : null;
  const label =
    bom ??
    CHARSET.exec(contentType)?.[1] ??
    /<meta[^>]{0,200}?charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(
      data.subarray(0, 4096).toString("latin1"),
    )?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(label).decode(data);
  } catch {
    return new TextDecoder().decode(data);
  }
}

/** Plain text: whitespace collapsed, no controls or direction marks, length limited. */
export function cleanText(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  const text = (value ?? "")
    .slice(0, maxLength * 4)
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "")
    .trim()
    .slice(0, maxLength)
    // Cutting can split a surrogate pair.
    .replace(/[\ud800-\udbff]$/, "")
    .toWellFormed()
    .trim();
  return text === "" ? null : text;
}

export function readMetadata(data: Buffer, contentType: string): PageMetadata {
  const meta = new Map<string, string>();
  const icons: string[] = [];
  const appleIcons: string[] = [];
  let base: string | null = null;
  let title = "";
  let titleState: "none" | "open" | "done" = "none";
  let done = false;

  const handler: TokenHandler = {
    onStartTag(token) {
      if (done) return;
      const attribute = (name: string) =>
        token.attrs.find((a) => a.name === name)?.value;
      switch (token.tagName) {
        case "body":
          done = true;
          break;
        case "title":
          tokenizer.state = TokenizerMode.RCDATA;
          if (titleState === "none") titleState = "open";
          break;
        case "script":
          tokenizer.state = TokenizerMode.SCRIPT_DATA;
          break;
        case "style":
        case "noframes":
          tokenizer.state = TokenizerMode.RAWTEXT;
          break;
        case "textarea":
          tokenizer.state = TokenizerMode.RCDATA;
          break;
        case "base":
          base ??= attribute("href") ?? null;
          break;
        case "meta": {
          const name = (
            attribute("property") ?? attribute("name")
          )?.toLowerCase();
          const content = attribute("content")?.trim();
          if (name && content && !meta.has(name)) meta.set(name, content);
          break;
        }
        case "link": {
          const rel = attribute("rel")?.toLowerCase().split(/\s+/) ?? [];
          const href = attribute("href")?.trim();
          if (!href) break;
          if (rel.includes("icon")) icons.push(href);
          else if (rel.includes("apple-touch-icon")) appleIcons.push(href);
          break;
        }
      }
    },
    onEndTag(token) {
      if (token.tagName === "title" && titleState === "open") {
        titleState = "done";
      }
      if (token.tagName === "head") done = true;
    },
    onCharacter(token) {
      if (titleState === "open") title += token.chars;
    },
    onWhitespaceCharacter(token) {
      if (titleState === "open") title += token.chars;
    },
    onNullCharacter() {},
    onComment() {},
    onDoctype() {},
    onEof() {},
  };
  const tokenizer = new Tokenizer({}, handler);
  tokenizer.write(decode(data, contentType), true);

  return {
    title: cleanText(meta.get("og:title") ?? title, TEXT_LIMITS.title),
    description: cleanText(
      meta.get("og:description") ?? meta.get("description"),
      TEXT_LIMITS.description,
    ),
    siteName: cleanText(meta.get("og:site_name"), TEXT_LIMITS.siteName),
    image:
      meta.get("og:image") ??
      meta.get("og:image:url") ??
      meta.get("og:image:secure_url") ??
      null,
    icons: [...icons, ...appleIcons],
    base,
  };
}
