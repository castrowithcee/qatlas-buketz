import type { ReferenceKind } from "@/lib/pages/format/types";
import { isAllowedUrl } from "@/lib/pages/format/url";

export type LinkKind = "page" | "task" | "project";
export type LinkTarget = { kind: LinkKind; id: string };

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PROJECT = `/workspaces/${ID}/projekte/(${ID})`;

/** The forms of src/lib/auth/routes.ts, each with the id of the object it shows. */
const FORMS: [LinkKind, RegExp][] = [
  ["task", `${PROJECT}/aufgaben/(${ID})`],
  ["page", `${PROJECT}/dokumentation/(${ID})`],
  ["page", `/workspaces/${ID}/(?:wissen|persoenlich)/${ID}/seiten/(${ID})`],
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
  return match(href, instance, FORMS);
}

export type OwnTarget = { kind: ReferenceKind; id: string };

const OWN_FORMS: [ReferenceKind, RegExp][] = [
  ...FORMS,
  ["teamspace", new RegExp(`^/workspaces/${ID}/wissen/(${ID})/?$`, "i")],
  ["file", new RegExp(`^/api/v1/files/(${ID})/content$`, "i")],
  [
    "file",
    new RegExp(
      `^/workspaces/${ID}(?:/(?:projekte|wissen|persoenlich|bases)/${ID})?/dateien/(${ID})/?$`,
      "i",
    ),
  ],
];

/**
 * As parseInstanceAddress, for everything a reference can name: what an address turns into when it is
 * pasted. It grants nothing, the reader's rights decide what is shown of the target.
 */
export function parseOwnAddress(href: string, instance: URL): OwnTarget | null {
  return match(href, instance, OWN_FORMS);
}

function match<K extends ReferenceKind>(
  href: string,
  instance: URL,
  forms: [K, RegExp][],
): { kind: K; id: string } | null {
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
  for (const [kind, form] of forms) {
    const found = form.exec(url.pathname);
    // The last id is the one of the object.
    if (found) return { kind, id: found.at(-1)!.toLowerCase() };
  }
  return null;
}
