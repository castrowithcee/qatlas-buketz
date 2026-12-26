/**
 * The content of a page as blocks in a Yjs state. Every conversion runs in a process of its own: nothing here blocks
 * the caller, and nothing here loads Yjs or the Markdown libraries.
 */

import { join } from "node:path";
import type {
  AnalyzedDocument,
  AnalyzeInput,
} from "@/lib/import/pages/analyze";
import type {
  ArchivePage,
  ArchivePagesInput,
} from "@/lib/import/pages/archive-page";
import type { LinkedDocument, LinkInput } from "@/lib/import/pages/linked";
import { FORMAT_VERSION } from "../format/types";
import type { SplitResult } from "../format/split-title";
import type {
  CompactDescriptionResult,
  FindBaseInput,
  FindBaseResult,
  DescriptionSource,
  MergeDescriptionInput,
  MergeDescriptionResult,
  OpenDescriptionResult,
  PrepareDescriptionInput,
  PrepareDescriptionResult,
} from "./description";
import type {
  OpenInput,
  OpenResult,
  RenderInput,
  RenderResult,
} from "./output";
import type { PrepareInput, PrepareResult } from "./prepare";
import type { CountMentionsInput, CountMentionsResult } from "./mentions";
import type { HideTargetsInput } from "./hide-targets";
import type { MergeInput, MergeResult } from "./merge";
import type { Publication } from "./publish-page";
import type { CompareInput } from "./compare";
import type { RelinkInput, RelinkResult } from "./relink";
import type { RestoreInput, RestoreResult } from "./restore";
import { ProcessPool } from "./process-pool";

export type { PageComparison, VersionSide } from "./compare";
export type {
  DescriptionPlan,
  DescriptionSource,
  FindBaseInput,
  FindBaseResult,
  MergeDescriptionInput,
  MergeDescriptionResult,
  OpenDescriptionResult,
  PrepareDescriptionInput,
  PrepareDescriptionResult,
} from "./description";
export type { MergeInput, MergeResult } from "./merge";
export type { RestoreResult } from "./restore";
export type {
  OpenInput,
  OpenResult,
  RenderInput,
  RenderResult,
  StoredPage,
} from "./output";
export type { Plan, PrepareInput, PrepareResult } from "./prepare";
export type { Source, StoredChange, WrittenChange } from "./source";
export type { Target } from "./targets";
export { ConversionError, type ConversionErrorCode } from "./process-pool";
export { FORMAT_VERSION };

// App and worker start in the folder that has `dist`: the repository, or /app in the image.
const FILE = join(
  /* turbopackIgnore: true */ process.cwd(),
  "dist",
  "page-converter.js",
);

const conversions = new ProcessPool(FILE, {
  processes: 2,
  queue: 50,
  timeoutMs: 30_000,
  heapMb: 1_024,
});
/** A process of its own, so that no slow conversion makes someone wait who holds the lock of a page. */
const merges = new ProcessPool(FILE, {
  processes: 1,
  queue: 50,
  timeoutMs: 10_000,
  heapMb: 1_024,
});

/** Of its own as well, because editors need it for every change. Only the service `collab` starts it. */
const texts = new ProcessPool(FILE, {
  processes: 2,
  queue: 50,
  timeoutMs: 10_000,
  heapMb: 1_024,
});

/** Reads a stored revision or version. The JSON is one of the three formats, `renderPage` makes the other two of it. */
export const openPage = (source: OpenInput): Promise<OpenResult> =>
  conversions.run("openPage", source);

export const renderPage = (input: RenderInput): Promise<RenderResult> =>
  conversions.run("renderPage", input);

/**
 * Of its own, because everybody with a link asks for it: however many do, nobody who works waits for
 * them.
 */
const publications = new ProcessPool(FILE, {
  processes: 1,
  queue: 50,
  timeoutMs: 10_000,
  heapMb: 1_024,
});

/** The same for a page that is public. */
export const renderPublicPage = (
  input: RenderInput & { publishedFor: Publication },
): Promise<RenderResult> => publications.run("renderPage", input);

/** What `openPage` gave, without the ids of the objects that the reader does not see. */
export const hideTargets = (
  input: HideTargetsInput,
): Promise<Uint8Array<ArrayBuffer>> => conversions.run("hideTargets", input);

/** The Yjs state of a page that still holds its Markdown, the same bytes every time. */
export const convertMarkdown = (input: {
  pageId: string;
  markdown: string;
}): Promise<Uint8Array> => conversions.run("convertMarkdown", input);

/** Before the lock: turns Markdown into a change of the revision its author has read. */
export const prepareWrite = (input: PrepareInput): Promise<PrepareResult> =>
  conversions.run("prepareWrite", input);

/** Two versions with the titles of what they point to. Gives a `PageComparison` as JSON in UTF-8. */
export const comparePages = (
  input: CompareInput,
): Promise<Uint8Array<ArrayBuffer>> => conversions.run("comparePages", input);

/** Before the lock: turns the way back to a version into a change of the revision its author has read. */
export const prepareRestore = (input: RestoreInput): Promise<RestoreResult> =>
  conversions.run("prepareRestore", input);

/** Who is mentioned anew on a page or in a description since it was last counted. */
export const countMentions = (
  input: CountMentionsInput,
): Promise<CountMentionsResult> => conversions.run("countMentions", input);

/** Before the lock: lets the blocks of a page show other files. */
export const relinkFiles = (input: RelinkInput): Promise<RelinkResult> =>
  conversions.run("relinkFiles", input);

/** Takes the title out of a Markdown document that becomes a page. */
export const splitDocument = (markdown: string): Promise<SplitResult> =>
  conversions.run("splitTitle", markdown);

/** What Markdown files of an import will be as pages. */
export const analyzeDocuments = (
  input: AnalyzeInput,
): Promise<AnalyzedDocument[]> => conversions.run("analyzeDocuments", input);

/** The contents of those pages with the ids of what their links point at. */
export const linkDocuments = (input: LinkInput): Promise<LinkedDocument[]> =>
  conversions.run("linkDocuments", input);

/** The contents of an archive of pages for an import. */
export const readArchivePages = (
  input: ArchivePagesInput,
): Promise<ArchivePage[]> => conversions.run("readArchivePages", input);

/** Under the lock, and only if the page has a newer revision than the one the change was prepared for. */
export const mergeWrite = (input: MergeInput): Promise<MergeResult> =>
  merges.run("mergeWrite", input);

/** The Yjs state of a description that has no log yet, the same bytes every time. */
export const convertDescription = (input: {
  taskId: string;
  text: string;
}): Promise<Uint8Array> => conversions.run("descriptionState", input);

/** One checkpoint for the last one and the changes after it. */
export const compactDescription = (
  updates: Uint8Array[],
): Promise<CompactDescriptionResult> =>
  conversions.run("compactDescription", updates);

/** The exact text of a stored revision. */
export const openDescription = (
  source: DescriptionSource,
): Promise<OpenDescriptionResult> => conversions.run("openDescription", source);

/** Under the lock: the exact text of a description that somebody has changed in an editor. */
export const readEditedDescription = (
  state: Uint8Array,
): Promise<OpenDescriptionResult> =>
  texts.run("openDescription", { format: FORMAT_VERSION, updates: [state] });

/** Before the lock: which revision an author most likely has read who does not say so. */
export const findDescriptionBase = (
  input: FindBaseInput,
): Promise<FindBaseResult> => conversions.run("findDescriptionBase", input);

/** Before the lock: turns a whole text into a change of the revision its author has read. */
export const prepareDescription = (
  input: PrepareDescriptionInput,
): Promise<PrepareDescriptionResult> =>
  conversions.run("prepareDescription", input);

/** Under the lock, and only if the task has a newer revision than the one the change was prepared for. */
export const mergeDescription = (
  input: MergeDescriptionInput,
): Promise<MergeDescriptionResult> => merges.run("mergeDescription", input);
