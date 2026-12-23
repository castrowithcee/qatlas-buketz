import { isAllowedUrl } from "@/lib/pages/format/url";

export type LinkKind = "page" | "task" | "project";
export type LinkTarget = { kind: LinkKind; id: string };

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PROJECT = `/workspaces/${ID}/projekte/(${ID})`;

/** The forms of src/lib/auth/routes.ts, each with the id of the object it shows. */
const FORMS: [LinkKind, RegExp][] = [
  ["task", `${PROJECT}/aufgaben/(${ID})`],
  ["page", `${PROJECT}/dokumentation/(${ID})`],
  ["page", `/workspaces/${ID}/wissen/${ID}/seiten/(${ID})`],
  ["project", `${PROJECT}(?:/board|/tabelle|/dokumentation)?`],
].map(([kind, path]) => [kind as LinkKind, new RegExp(`^${path}/?$`, "i")]);

/**
 * The page, task or project of this instance that an address shows, null for every other one. An
 * address is absolute with exactly the scheme, host and port of the instance, or a path from its root.
 */
export function parseInstanceAddress(
  href: string,
  instance: URL,
): LinkTarget | null {
  if (!isAllowedUrl(href)) return null;
  let url: URL;
  try {
    url = new URL(href, instance);
  } catch {
    return null;
  }
  if (url.origin !== instance.origin || url.username || url.password) {
    return null;
  }
  for (const [kind, form] of FORMS) {
    const found = form.exec(url.pathname);
    // The last id is the one of the object.
    if (found) return { kind, id: found.at(-1)!.toLowerCase() };
  }
  return null;
}
