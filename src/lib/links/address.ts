import type { ReferenceKind } from "@/lib/pages/format/types";
import { isAllowedUrl } from "@/lib/pages/format/url";

/** What a reference in a page and a field of a base can link to. */
export type NamedKind = "page" | "task" | "project";
/** Teamspaces are only linked to from boards. */
export type TargetKind = NamedKind | "board" | "teamspace";
/** What has links. An entry of a base is never the target of one. */
export type LinkKind = TargetKind | "base_entry";
export type LinkTarget = { kind: TargetKind; id: string };

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PROJECT = `/workspaces/${ID}/projekte/(${ID})`;

/** The forms of src/lib/auth/routes.ts, each with the id of the object it shows. */
const FORMS: [NamedKind, RegExp][] = [
  ["task", `${PROJECT}/aufgaben/(${ID})`],
  ["page", `${PROJECT}/dokumentation/(${ID})`],
  ["page", `/workspaces/${ID}/(?:wissen|persoenlich)/${ID}/seiten/(${ID})`],
  ["project", `${PROJECT}(?:/board|/tabelle|/dokumentation)?`],
].map(([kind, path]) => [kind as NamedKind, new RegExp(`^${path}/?$`, "i")]);
/** See boardPath. */
const BOARD_FORM: ["board", RegExp] = [
  "board",
  new RegExp(
    `^/workspaces/${ID}/(?:projekte|wissen|persoenlich)/${ID}/boards/(${ID})/?$`,
    "i",
  ),
];

/**
 * The page, task, project or board of this instance that an address shows, null for every other one.
 * An address is absolute with exactly the scheme, host and port of the instance, or a path from its root.
 */
export function parseInstanceAddress(
  href: string,
  instance: URL,
): LinkTarget | null {
  return match(href, instance, [...FORMS, BOARD_FORM]);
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
 * pasted. It grants nothing, the reader's rights decide what is shown of the target. No reference
 * names a board, its address stays a link.
 */
export function parseOwnAddress(href: string, instance: URL): OwnTarget | null {
  return match(href, instance, OWN_FORMS);
}

/** Everything of this instance that has an address, for the links on a board. */
export function parseAnyAddress(
  href: string,
  instance: URL,
): LinkTarget | OwnTarget | null {
  return match(href, instance, [...OWN_FORMS, BOARD_FORM]);
}

/** See basePath. The address of one of its tables names the base as well. */
const BASE_FORM: ["base", RegExp] = [
  "base",
  new RegExp(
    `^/workspaces/${ID}/bases/(${ID})(?:/tabellen(?:/${ID})?)?/?$`,
    "i",
  ),
];

/** As parseAnyAddress, and the bases, for what a message of the chat names. */
export function parseChatAddress(
  href: string,
  instance: URL,
): LinkTarget | OwnTarget | { kind: "base"; id: string } | null {
  return match(href, instance, [...OWN_FORMS, BOARD_FORM, BASE_FORM]);
}

function match<K extends string>(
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
