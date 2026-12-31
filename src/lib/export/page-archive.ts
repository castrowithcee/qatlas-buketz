import type { Actor } from "@/lib/auth/actor";
import { drawBoardAlone, openBoard } from "@/lib/boards";
import { BoardStateError } from "@/lib/boards/format";
import { outsideSnapshot } from "@/lib/db/snapshot";
import { getFilesForArchive, openFileVersion } from "@/lib/files";
import {
  locatePageForExport,
  listPlacePagesForExport,
  readPageForExport,
  readTargetTitles,
  renderForExport,
  type PlacePage,
} from "@/lib/pages";
import { listTargets, type Target } from "@/lib/pages/collab/targets";
import { sortedJson } from "@/lib/pages/format/canonical";
import { HIDDEN_TARGET, type Page } from "@/lib/pages/format/types";
import type { ObjectKind } from "@/lib/pages/format/write-inline";
import { locateOwnPlace } from "@/lib/personal/export";
import type { ExportScope } from "@/lib/places/private";
import { getSymbolForExport } from "@/lib/symbols/export";
import { SYMBOL_IMAGE_TYPES, type SymbolImageType } from "@/lib/symbols/rules";
import { getTeamspace } from "@/lib/teamspaces";
import { closedWith } from "./archive";
import { pageFile } from "./frontmatter";
import {
  heldDelivery,
  type HeldContext,
  type HeldDelivery,
} from "./held-delivery";
import { gathered } from "./json";
import { nameInArchive, safeBaseName } from "./names";
import {
  PAGE_ARCHIVE_FORMAT,
  PAGE_ARCHIVE_FORMAT_VERSION,
  PAGE_ARCHIVE_MANIFEST,
  rewriteTargets,
  type PageArchiveManifest,
} from "./page-format";
import { zip, type ZipEntry } from "./zip";

export type PageArchiveSource =
  | { kind: "page" | "tree"; pageId: string }
  | { kind: "teamspace"; teamspaceId: string }
  /** The own personal area or a project in it, no other. */
  | { kind: "personal" | "project"; placeId: string };

type Located = { workspaceId: string; placeId: string; title: string };

async function locate(
  actor: Actor,
  source: PageArchiveSource,
): Promise<Located | null> {
  if ("pageId" in source) return locatePageForExport(actor, source.pageId);
  if ("placeId" in source) return locateOwnPlace(actor, source.placeId);
  const teamspace = await getTeamspace(actor, source.teamspaceId);
  return (
    teamspace && {
      workspaceId: teamspace.workspaceId,
      placeId: source.teamspaceId,
      title: teamspace.name,
    }
  );
}

/** The pages of the export, parents before their children and siblings in their order. */
function selected(
  source: PageArchiveSource,
  pages: PlacePage[],
): { page: PlacePage; parent: PlacePage | null }[] {
  const children = Map.groupBy(pages, ({ parentId }) => parentId);
  const roots =
    "pageId" in source
      ? pages.filter(({ id }) => id === source.pageId.toLowerCase())
      : (children.get(null) ?? []);
  const result: { page: PlacePage; parent: PlacePage | null }[] = [];
  const stack = roots
    .toReversed()
    .map((page) => ({ page, parent: null as PlacePage | null }));
  while (stack.length > 0) {
    const entry = stack.pop()!;
    result.push(entry);
    if (source.kind === "page") continue;
    for (const page of (children.get(entry.page.id) ?? []).toReversed()) {
      stack.push({ page, parent: entry.page });
    }
  }
  return result;
}

/**
 * A page, a page with its subpages or all pages of a place as a ZIP in the format of
 * page-format.ts, with the files their content shows. not_found without project.view. Only what the account may read is in it, and it breaks off like the export of a
 * workspace. Of files that lie in places of the team an own place only has the name.
 */
export async function exportPageArchive(
  actor: Actor,
  source: PageArchiveSource,
  options: Pick<
    Parameters<typeof heldDelivery>[2],
    "authenticated" | "signal" | "limits" | "readHeld"
  >,
): Promise<HeldDelivery> {
  const found = await locate(actor, source);
  if (!found) return { status: "not_found" };
  const { workspaceId, placeId } = found;
  const needed = { "project.view": [placeId] };
  return heldDelivery(
    actor,
    workspaceId,
    { ...options, archive: true, needed },
    async () => {
      const current = await locate(actor, source);
      if (current?.placeId !== placeId) return null;
      const pages = selected(
        source,
        await listPlacePagesForExport(actor, placeId),
      );
      return "pageId" in source && pages.length === 0
        ? null
        : { title: current.title, pages };
    },
    ({ title, pages }, context) => ({
      fileName: `${safeBaseName(title, "Seiten")}-Seitenarchiv.zip`,
      source: gathered(
        zip(
          entries(
            actor,
            { kind: source.kind, title },
            pages,
            context,
            "placeId" in source ? "own" : "team",
          ),
        ),
      ),
    }),
  );
}

type ArchivedFile = PageArchiveManifest["files"][number];
type Outside = PageArchiveManifest["outside"][number];
type Listed = Awaited<ReturnType<typeof getFilesForArchive>>[number];

async function* entries(
  actor: Actor,
  source: PageArchiveManifest["source"],
  pages: ReturnType<typeof selected>,
  { check, documentDone, signal }: HeldContext,
  scope: ExportScope,
): AsyncGenerator<ZipEntry> {
  const pageIds = new Map(
    pages.map(({ page }, i) => [page.id, `page-${i + 1}`]),
  );
  const files = new Map<string, { entry: ArchivedFile; listed: Listed }>();
  const outside = new Map<string, Outside>();
  const manifest: PageArchiveManifest = {
    format: PAGE_ARCHIVE_FORMAT,
    formatVersion: PAGE_ARCHIVE_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    source,
    pages: [],
    files: [],
    outside: [],
    hiddenReferences: 0,
  };

  for (const { page, parent } of pages) {
    await check();
    const id = pageIds.get(page.id)!;
    const fields = page.fields.map((field) =>
      field.type === "person" ? { ...field, value: null } : field,
    );
    const listed: PageArchiveManifest["pages"][number] = {
      id,
      origin: page.id,
      parent: parent && pageIds.get(parent.id)!,
      title: page.title,
      type: page.type,
      labels: page.labels,
      fields,
      content: null,
      markdown: null,
      html: null,
      ...(page.review && { review: page.review }),
    };
    manifest.pages.push(listed);
    const symbol = await getSymbolForExport(actor, page.id);
    if (symbol) {
      const { image, ...chosen } = symbol;
      const extension =
        image && SYMBOL_IMAGE_TYPES[image.contentType as SymbolImageType];
      const path = image && `pages/${id}/symbol.${extension}`;
      listed.symbol = { ...chosen, image: path };
      if (path) yield { name: path, data: image.content };
    }
    const { content } = await readPageForExport(actor, page.id, scope);
    if (content === null) continue;

    const stored = JSON.parse(content) as Page;
    const targets = listTargets(stored.content ?? []).filter(
      (target) => target.id !== HIDDEN_TARGET,
    );
    const titles = new Map(
      (await readTargetTitles(actor, page.id, targets)).map((it) => [
        `${it.kind} ${it.id.toLowerCase()}`,
        it.title,
      ]),
    );
    const unknown = targets.flatMap(({ kind, id }) =>
      kind === "file" && !files.has(id.toLowerCase()) ? [id.toLowerCase()] : [],
    );
    const fetched = new Map(
      (await getFilesForArchive(actor, unknown, scope)).map((it) => [
        it.id,
        it,
      ]),
    );

    /** What the rendering of this page shows of its targets, by their ids in the archive. */
    const shown = new Map<
      string,
      {
        kind: ObjectKind;
        id: string;
        title: string | null;
        href?: string;
        picture?: string;
      }
    >();
    const drawn = await drawBoards(actor, targets, titles);
    /** What the HTML embeds of these, by their ids in the archive. */
    const pictures = new Map<string, Buffer>();
    let pictureBytes = 0;
    const scans: { id: string; state: Listed["scanStatus"] }[] = [];
    const name = (kind: ObjectKind, target: string): string => {
      const key = target.toLowerCase();
      let title = titles.get(`${kind} ${key}`) ?? null;
      let result: string;
      let href: string | undefined;
      let file = kind === "file" ? files.get(key) : undefined;
      const found = kind === "file" ? fetched.get(key) : undefined;
      if (!file && found) {
        const entry: ArchivedFile = {
          id: `file-${files.size + 1}`,
          origin: found.id,
          name: found.name,
          contentType: found.contentType,
          size: found.size,
          sha256: found.sha256,
          path: null,
          missing: null,
        };
        if (found.scanStatus === "pending" || found.scanStatus === "blocked") {
          entry.missing = found.scanStatus;
        } else {
          entry.path = `files/${entry.id}/${nameInArchive(found.name)}`;
        }
        file = { entry, listed: found };
        files.set(key, file);
        manifest.files.push(entry);
      }
      const inArchive = kind === "page" ? pageIds.get(key) : undefined;
      if (file) {
        result = file.entry.id;
        title = file.entry.name;
        if (file.listed.scanStatus !== "clean") {
          scans.push({ id: result, state: file.listed.scanStatus });
        }
      } else if (inArchive) {
        result = inArchive;
        // Only a path of an instance passes the converter; htmlDocument turns it around.
        href = `${PAGE_HREF}${inArchive}`;
      } else {
        let entry = outside.get(`${kind} ${key}`);
        if (!entry) {
          entry = { id: `outside-${outside.size + 1}`, kind, title };
          outside.set(`${kind} ${key}`, entry);
          manifest.outside.push(entry);
        }
        result = entry.id;
      }
      const picture = kind === "board" ? drawn.get(key) : undefined;
      if (picture) {
        // Once for every block that shows the board.
        pictureBytes += picture.length;
        if (pictureBytes <= MAX_PICTURES_BYTES) pictures.set(result, picture);
        else pictures.delete(result);
      }
      shown.set(`${kind} ${result}`, {
        kind,
        id: result,
        title,
        ...(href && { href }),
        ...(pictures.has(result) && { picture: `${BOARD_HREF}${result}/svg` }),
      });
      return result;
    };

    const { page: rewritten, hidden } = rewriteTargets(stored, name);
    manifest.hiddenReferences += hidden;
    const json = sortedJson(rewritten);
    const bytes = new TextEncoder().encode(json);
    const render = { page: bytes, titles: [...shown.values()], scans };

    listed.content = `pages/${id}/content.json`;
    yield { name: listed.content, data: Buffer.from(json) };
    const markdown = await renderForExport({ ...render, as: "markdown" });
    if (markdown.ok) {
      listed.markdown = `pages/${id}/page.md`;
      yield {
        name: listed.markdown,
        data: pageFile(
          {
            ...{ id, title: page.title, type: listed.type },
            ...{ labels: page.labels, fields },
          },
          markdown.text,
        ),
      };
    }
    const html = await renderForExport({ ...render, as: "html" });
    if (!html.ok) throw new Error("A page cannot be shown");
    listed.html = `pages/${id}/page.html`;
    yield {
      name: listed.html,
      data: htmlDocument(
        page.title,
        Buffer.from(html.text).toString(),
        manifest.files,
        pictures,
      ),
    };
  }

  await documentDone();
  for (const { entry, listed } of files.values()) {
    if (entry.path === null) continue;
    await check();
    const opened = await outsideSnapshot(() =>
      openFileVersion(actor, entry.origin, listed.version),
    );
    if (opened.status !== "ok") {
      entry.path = null;
      entry.missing = opened.status;
      continue;
    }
    const content = closedWith(signal, opened.content);
    yield {
      name: entry.path,
      size: opened.size,
      stored: true,
      content: (async function* () {
        let read = 0;
        for await (const chunk of content) {
          read += chunk.length;
          yield chunk;
        }
        // Never a file that is shorter without a word.
        if (read !== entry.size) throw new Error("A file is incomplete");
      })(),
    };
  }
  yield {
    name: PAGE_ARCHIVE_MANIFEST,
    data: Buffer.from(JSON.stringify(manifest)),
  };
}

const PAGE_HREF = "/qatlas-one-archive/";
const BOARD_HREF = "/api/v1/boards/";
/** Of one board, and of all that the HTML of a page embeds. Beyond that it only names them. */
const MAX_PICTURE_BYTES = 2_000_000;
const MAX_PICTURES_BYTES = 16_000_000;

/** The boards among the targets that have a title, as images by their id in lower case. */
async function drawBoards(
  actor: Actor,
  targets: Target[],
  titles: ReadonlyMap<string, string | null>,
): Promise<Map<string, Buffer>> {
  const drawn = new Map<string, Buffer>();
  let bytes = 0;
  for (const { kind, id } of targets) {
    const key = id.toLowerCase();
    if (kind !== "board" || !titles.get(`board ${key}`)) continue;
    let picture: Buffer;
    try {
      const board = await openBoard(actor, id);
      if (!board) continue;
      picture = Buffer.from(drawBoardAlone(board));
    } catch (error) {
      // A damaged board must not keep the page from being exported.
      if (!(error instanceof BoardStateError)) throw error;
      continue;
    }
    if (picture.length > MAX_PICTURE_BYTES) continue;
    bytes += picture.length;
    if (bytes > MAX_PICTURES_BYTES) break;
    drawn.set(key, picture);
  }
  return drawn;
}

const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * The HTML of a page as a document, with its links to pages and files pointing into the archive and the
 * pictures of boards in it. As an image nothing in them runs.
 */
export function htmlDocument(
  title: string,
  body: string,
  files: readonly ArchivedFile[],
  pictures: ReadonlyMap<string, Buffer> = new Map(),
): Buffer {
  const paths = new Map(
    files.flatMap(({ id, path }) => (path ? [[id, path]] : [])),
  );
  // Only tags match: a "<" in a text is written as an entity.
  const pages = body.replace(
    new RegExp(`<a href="${PAGE_HREF}(page-\\d+)"`, "g"),
    '<a href="../$1/page.html"',
  );
  const linked = pages.replace(
    /(<(?:img src|a href))="\/api\/v1\/files\/(file-\d+)\/content"/g,
    (all, tag: string, id: string) => {
      const path = paths.get(id);
      if (!path) return all;
      const to = path.split("/").map(encodeURIComponent).join("/");
      return `${tag}="../../${to}"`;
    },
  );
  const drawn = linked.replace(
    new RegExp(`(<img src)="${BOARD_HREF}(outside-\\d+)/svg"`, "g"),
    (all, tag: string, id: string) => {
      const picture = pictures.get(id);
      return picture
        ? `${tag}="data:image/svg+xml;base64,${picture.toString("base64")}"`
        : all;
    },
  );
  return Buffer.from(
    `<!doctype html>\n<meta charset="utf-8">\n<title>${escaped(title)}</title>\n<h1>${escaped(title)}</h1>\n${drawn}\n`,
  );
}
