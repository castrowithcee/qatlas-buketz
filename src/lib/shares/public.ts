import { readAuthEnv } from "@/lib/auth/config";
import { publicFilePath, publicSharePath } from "@/lib/auth/routes";
import { renderPublicPage } from "@/lib/pages/collab";
import { toPageBody, type PageBody } from "@/lib/pages/view";
import { getStorage } from "@/lib/storage";
import { knownSymbol } from "@/lib/symbols/library";
import type { PageSymbol } from "@/lib/symbols/rules";
import type { SharedDownload } from "./files";
import { isPublicAddress, readPublic } from "./public-access";
import { inReadingOrder, type InOrder } from "./public-tree";

/**
 * What everybody reads who has the link of a public share, without an account. Null is the one answer
 * for a link that never was, has ended or rests, and for what is not part of the share.
 */

export type PublicTreePage = InOrder<{
  id: string;
  /** Null for the shared page itself and for the top pages of a teamspace. */
  parentId: string | null;
  title: string;
  /** See publicSymbolPath for the image. */
  symbol: PageSymbol | null;
}>;
export type PublicSite = {
  /** Of a teamspace that is shared as a whole. */
  name: string | null;
  /** All of them, each followed by those below it. */
  pages: PublicTreePage[];
  /** Null only for a teamspace without any page. */
  page: { id: string; title: string; body: PageBody } | null;
};

type TreeRow = {
  name: string | null;
  pages: {
    id: string;
    parentId: string | null;
    title: string;
    icon: string | null;
    color: string | null;
    imageId: string | null;
  }[];
};
type PageRow = {
  title: string;
  content: string | null;
  /** Without name and state: not released by the virus scan. */
  files: {
    id: string;
    name: string | null;
    state: "clean" | "unscanned" | null;
  }[];
};

/** A page of the share with the tree around it, without an ID the first one. */
export async function getPublicSite(
  token: string,
  pageId: string | null,
): Promise<PublicSite | null> {
  if (!isPublicAddress(token, pageId)) return null;
  const found = await readPublic(async (client) => {
    const { rows } = await client.query<{ tree: TreeRow | null }>(
      "SELECT app.read_public_tree($1) AS tree",
      [token],
    );
    const tree = rows[0]!.tree;
    if (!tree) return null;
    const pages = inReadingOrder(
      tree.pages.map(({ id, parentId, title, icon, color, imageId }) => ({
        id,
        parentId,
        title,
        symbol:
          icon || color || imageId
            ? { icon: knownSymbol(icon), color, imageId }
            : null,
      })),
    );
    const id = pageId?.toLowerCase() ?? pages[0]?.id;
    if (id === undefined) return { name: tree.name, pages, page: null };
    const read = await client.query<PageRow>(
      "SELECT title, content, files FROM app.read_public_page($1, $2)",
      [token, id],
    );
    const page = read.rows[0];
    return page ? { name: tree.name, pages, page: { id, ...page } } : null;
  });
  if (!found) return null;
  const { name, pages, page } = found;
  if (!page) return { name, pages, page };
  const { id, title } = page;
  const body = await toPageBody(render(token, page, pages));
  return { name, pages, page: { id, title, body: body! } };
}

const IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

async function render(
  token: string,
  { id, content, files }: PageRow & { id: string },
  pages: PublicTreePage[],
) {
  // An empty page may have no stored content.
  const stored = content ?? '{"formatVersion":1,"type":"doc"}';
  const named = new Set(stored.match(IDS));
  const rendered = await renderPublicPage({
    page: new TextEncoder().encode(stored),
    as: "html",
    embedded: true,
    titles: [
      ...pages
        .filter((page) => named.has(page.id))
        .map((page) => ({
          kind: "page" as const,
          id: page.id,
          title: page.title,
          href: publicSharePath(token, page.id),
        })),
      ...files.flatMap(({ id: file, name }) =>
        name === null
          ? []
          : {
              kind: "file" as const,
              id: file,
              title: name,
              content: publicFilePath(token, id, file),
            },
      ),
    ],
    scans: files.flatMap(({ id: file, state }) =>
      state === "unscanned" ? { id: file, state } : [],
    ),
    publishedFor: {
      instance: readAuthEnv().publicUrl.origin,
      notReleased: files
        .filter(({ name }) => name === null)
        .map((file) => file.id),
    },
  });
  if (!rendered.ok) throw new Error("The stored page is not valid");
  return { body: rendered.text, headings: rendered.headings };
}

export type PublicDownload = SharedDownload & { searchable: boolean };

/** A file that the page shows by its stored content. */
export async function getPublicDownload(
  token: string,
  pageId: string,
  fileId: string,
): Promise<PublicDownload | null> {
  if (!isPublicAddress(token, pageId, fileId)) return null;
  const { rows } = await readPublic((client) =>
    client.query<Omit<PublicDownload, "open"> & { storageKey: string }>(
      `SELECT name, content_type AS "contentType", size::double precision AS size, sha256,
              storage_key AS "storageKey", searchable
         FROM app.read_public_file($1, $2, $3)`,
      [token, pageId, fileId],
    ),
  );
  if (!rows[0]) return null;
  const { storageKey, ...file } = rows[0];
  return { ...file, open: (range) => getStorage().read(storageKey, range) };
}

export type PublicImage = {
  contentType: string;
  content: Buffer;
  searchable: boolean;
};

/** The image that is the symbol of a page of the share. */
export async function getPublicSymbol(
  token: string,
  imageId: string,
): Promise<PublicImage | null> {
  if (!isPublicAddress(token, imageId)) return null;
  const { rows } = await readPublic((client) =>
    client.query<PublicImage>(
      `SELECT content_type AS "contentType", content, searchable FROM app.read_public_symbol($1, $2)`,
      [token, imageId],
    ),
  );
  return rows[0] ?? null;
}
