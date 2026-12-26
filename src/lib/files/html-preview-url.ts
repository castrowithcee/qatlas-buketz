/** The second domain, from which HTML files run with their scripts. Optional, and never related to PUBLIC_URL. */
import { isIP } from "node:net";
import { readAuthEnv } from "@/lib/auth/config";

/** All there is on the second domain lies below it. */
export const HTML_RUNS_PREFIX = "/html/";

const HOST = /^(?:\[[\da-f:]+\]|[\w-]+(?:\.[\w-]+)*)$/;

const invalid = (why: string) =>
  new Error(`Environment variable HTML_PREVIEW_URL ${why}`);

/** The host as it is compared: lower case, IDN and numbers as the URL parser writes them, no dot at the end. */
const hostOf = ({ hostname }: URL) => hostname.replace(/\.$/, "");

/**
 * The end of a name below which two names may belong together for a browser. Without the Public
 * Suffix List always the last two parts, so it also refuses two names below co.uk that do not.
 */
const endOf = (host: string) =>
  isIP(host.replace(/^\[|\]$/g, ""))
    ? host
    : host.split(".").slice(-2).join(".");

/**
 * Null without a second domain. Throws for one that a browser could take for the same site as the
 * app: cookies and storage of the app would then be within reach of what runs there.
 */
export function readHtmlPreviewUrl(
  env: Record<string, string | undefined> = process.env,
): URL | null {
  const raw = env.HTML_PREVIEW_URL?.trim();
  if (!raw) return null;
  if (!URL.canParse(raw)) throw invalid("is not a valid URL");
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw invalid("must use http or https");
  }
  url.hostname = hostOf(url);
  if (url.href !== `${url.origin}/`) {
    throw invalid(
      "must be scheme, host and port only, without path, query or credentials",
    );
  }
  // The rest of what a URL allows there means something else in a content security policy.
  if (!HOST.test(url.hostname)) throw invalid("has no valid host name");

  const { publicUrl } = readAuthEnv(env);
  if (publicUrl.protocol === "https:" && url.protocol !== "https:") {
    throw invalid("must use https because PUBLIC_URL does");
  }
  const own = hostOf(publicUrl);
  const other = url.hostname;
  if (
    endOf(own) === endOf(other) ||
    own.endsWith(`.${other}`) ||
    other.endsWith(`.${own}`)
  ) {
    throw invalid(
      `(${other}) is too close to PUBLIC_URL (${own}). HTML files with scripts need an entirely different domain, whose last two parts are not the same. Another port, a subdomain or a second name below the same domain is not enough. Leave it empty to show HTML files without their scripts`,
    );
  }
  return url;
}

const nameOf = (host: string) =>
  host && URL.canParse(`http://${host}`)
    ? hostOf(new URL(`http://${host}`))
    : null;

/** Whether a request came in through the second domain. A proxy may leave out the port, or name one or more hosts apart. */
export function isHtmlPreviewHost(headers: Headers): boolean {
  const url = readHtmlPreviewUrl();
  return (
    url !== null &&
    ["host", "x-forwarded-host"]
      .flatMap((name) => headers.get(name)?.split(",") ?? [])
      .some((host) => nameOf(host.trim()) === url.hostname)
  );
}
