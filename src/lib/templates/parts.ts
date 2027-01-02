import {
  BOARD_FORMAT,
  type BoardElement,
  type BoardLook,
} from "@/lib/boards/format";
import {
  APP_FORMAT_VERSION,
  readApp,
  type AppDocument,
} from "@/lib/apps/format";
import type {
  Color,
  ListedCatalog,
  StatusCategory,
} from "@/lib/catalogs/rules";
import type {
  BaseAutomationAction,
  BaseAutomationTrigger,
} from "@/lib/automations/base-rules";
import type {
  AutomationAction,
  AutomationTrigger,
} from "@/lib/automations/rules";
import type { DiagramPosition } from "@/lib/bases/diagram";
import type { BaseFieldLink, NumberFormat } from "@/lib/bases/fields";
import type {
  BaseViewPresentation,
  LookupAggregation,
} from "@/lib/bases/rules";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import type { BaseFieldType, FieldType, FieldValue } from "@/lib/fields/value";
import type { FieldValues } from "@/lib/fields/values";
import { FORMAT_VERSION, type Page } from "@/lib/pages/format/types";
import type { ProjectLink } from "@/lib/projects/details";
import type { ProjectHistoryAccess } from "@/lib/projects/history-access";
import type { ProjectSharing } from "@/lib/projects/sharing";
import type { ExportedSymbol } from "@/lib/symbols/export";
import type { Priority } from "@/lib/tasks/rules";
import type { Presentation, StoredViewOptions } from "@/lib/views/rules";
import { workflowOfRule } from "@/lib/automations/as-workflow";
import { readWorkflow, type Workflow } from "@/lib/workflows/schema";
import type { PlaceTemplateKind } from "./rules";

/**
 * What a template is made of, and how app.template_part keeps it. A template of any kind has parts of these kinds. Their
 * content names one of them by its id here, everything else by the id of the object.
 */

/**
 * Of what a part has besides its content, which has a version of its own. A change here gets a new version and the way
 * from the older ones in readParts, with a sample in tests/compat/templates.
 */
export const TEMPLATE_FORMAT_VERSION = 3;

type Part_<Kind extends string> = {
  kind: Kind;
  id: string;
  /** The page or the task above it, of entries and apps their base. Always null for a board or a place. */
  parentId: string | null;
  title: string;
  symbol: ExportedSymbol | null;
};
/** With the type that the value belongs to. A field that has another one by then does not get it. */
export type PartField = { id: string; type: FieldType; value: FieldValue };
export type PagePart = Part_<"page"> & {
  labels: string[];
  fields: PartField[];
  page: Page;
};
export type BoardPart = Part_<"board"> & {
  look: BoardLook;
  /** As they are stored, also of a type that this version does not know. */
  elements: BoardElement[];
};

/** The status is not kept: a new task begins in the first open one. */
export type TaskPart = Part_<"task"> & {
  /** Markdown. */
  description: string;
  labels: string[];
  type: string | null;
  priority: Priority;
  milestone: boolean;
  fields: PartField[];
  /** One of the sections of the project. */
  section: string | null;
  /** The parts that it waits for. */
  blockedBy: string[];
  /** Attached ones. */
  files: string[];
  /** Its place in the order in which the tasks were made, in which subtasks are shown. */
  created: number;
};

type Named = { id: string; name: string };
/** What the parts name of the workspace, with what it takes to make it again somewhere where it is missing. */
export type PartCatalogs = {
  /**
   * The lists that a project uses. Statuses and taskTypes are all active entries of them then, in their order, and
   * nothing in the template names any other. Null for a teamspace and for what was saved with format 1, which has only
   * the statuses and types that something in it names.
   */
  lists: Record<ListedCatalog, Named> | null;
  statuses: (Named & {
    category: StatusCategory;
    color: Color;
    /** Of the one that the checkbox sets. Format 1 does not tell. */
    isDefaultDone?: boolean;
  })[];
  labels: (Named & { color: Color })[];
  taskTypes: Named[];
  fields: (Named & {
    description: string;
    type: FieldType;
    /** Of the project alone, so a new project gets one of its own. */
    isOwn: boolean;
    options: (Named & { color: Color; icon?: string })[];
  })[];
};
export type PartView = {
  name: string;
  presentation: Presentation;
  options: StoredViewOptions;
};
/** In the place of workflows up to format 2. */
export type PartRule = {
  trigger: AutomationTrigger;
  action: AutomationAction;
};
/** What is published and what is being changed, at least one of both. */
export type PartWorkflow = {
  name: string;
  published: Workflow | null;
  draft: Workflow | null;
};
/** What belongs to a project or teamspace itself. Of a teamspace that is description, catalogs and files. */
export type PlaceContent = {
  description: string;
  catalogs: PartCatalogs;
  folders: (Named & { parentId: string | null })[];
  /** Those of its file storage, of a folder or of its top. */
  files: { id: string; folderId: string | null }[];
  project: {
    color: Color | null;
    webLinks: ProjectLink[];
    sharing: ProjectSharing;
    historyAccess: ProjectHistoryAccess;
    hidesShortIds: boolean;
    instructions: string;
    sections: Named[];
    bindings: {
      fieldId: string;
      target: "task" | "project";
      required: boolean;
      alwaysShown: boolean;
      defaultValue: FieldValue;
    }[];
    values: PartField[];
    views: PartView[];
    workflows: PartWorkflow[];
  } | null;
};
export type PlacePart = Part_<Exclude<PlaceTemplateKind, "base">> & {
  place: PlaceContent;
};

/**
 * A field of a base. Tables, fields, options, views and workflows have ids of the template alone, by which everything in it
 * names them. An id that none of them has is one of the workspace, such as the table of another base. What only some
 * types have is missing for the others.
 */
export type PartBaseField = Named & {
  description: string;
  type: BaseFieldType;
  required: boolean;
  defaultValue: FieldValue;
  format?: NumberFormat;
  options?: (Named & { color: Color; icon?: string; active: boolean })[];
  link?: Pick<BaseFieldLink, "kind" | "multiple"> & {
    /** Null unless it links to entries. */
    tableId: string | null;
    /** The field of the other side, which names this one. Never in another base. */
    otherId: string | null;
  };
  lookup?: {
    linkId: string;
    aggregation: LookupAggregation;
    /** Null for a count. */
    fieldId: string | null;
  };
  /** As it is stored: with {#id} in the place of each field. */
  formula?: string;
  /** Of a button. */
  label?: string;
};
export type PartBaseTable = Named & {
  description: string;
  /** In their order, the first one names the entries. */
  fields: PartBaseField[];
  /** The shared ones in their order. */
  views: (Named & {
    presentation: BaseViewPresentation;
    options: BaseViewOptions;
  })[];
};
/** In the place of workflows up to format 2. */
export type PartBaseRule = {
  id: string;
  trigger: BaseAutomationTrigger;
  action: BaseAutomationAction;
};
export type PartBaseWorkflow = PartWorkflow & { id: string };
export type BaseContent = {
  description: string;
  /** Null for the one that every new base has. */
  timeZone: string | null;
  tables: PartBaseTable[];
  /** Where the cards of the tables stand. */
  diagram: DiagramPosition[];
  workflows: PartBaseWorkflow[];
};
export type BasePart = Part_<"base"> & { base: BaseContent };

/** The draft of an app over the base. Who sees what in it is not kept. Of symbol an app has icon and color alone. */
export type AppPart = Part_<"base_app"> & {
  description: string;
  app: AppDocument;
};

/**
 * An entry of a base, without what is empty. Its links in the base stand at one of both ends alone, and those out of it
 * have the id of what they lead to. Of what is calculated it says nothing.
 */
export type PartEntry = {
  id: string;
  values?: FieldValues;
  /** By the field. */
  links?: Record<string, string[]>;
  files?: Record<string, string[]>;
  /** Files of the entry itself. */
  attached?: string[];
  /** Markdown. */
  description?: string;
};
/** Some of the entries of a table in their order. A table has as many of these parts as it takes, behind each other. */
export type EntriesPart = Part_<"base_entries"> & {
  /** One of those of the base. */
  table: string;
  count: number;
  /** The JSON of a list of PartEntry. It stays a text, because all of them together would fill the memory. */
  entries: string;
};
export const entriesOf = ({ entries }: EntriesPart) =>
  JSON.parse(entries) as PartEntry[];

export type Part =
  | PagePart
  | BoardPart
  | TaskPart
  | PlacePart
  | BasePart
  | AppPart
  | EntriesPart;

/** The kind of the part that is above one of this kind. */
export const parentKindOf = (kind: Part["kind"]): Part["kind"] =>
  kind === "base_entries" || kind === "base_app" ? "base" : kind;

export type PartRow = {
  id: string;
  kind: Part["kind"];
  parentId: string | null;
  title: string;
  /** Of the content. */
  format: number;
  details: unknown;
  /** JSON. */
  content: string;
  symbolImage: Buffer | null;
  symbolImageType: string | null;
};

type Symbol_ = Omit<ExportedSymbol, "image"> | null;
type PageDetails = Pick<PagePart, "labels" | "fields"> & { symbol: Symbol_ };
type BoardDetails = Pick<BoardPart, "look"> & { symbol: Symbol_ };
type AppDetails = Pick<AppPart, "description"> & { symbol: Symbol_ };
type EntriesDetails = Pick<EntriesPart, "table" | "count"> & { symbol: null };
type TaskDetails = Omit<TaskPart, keyof Part_<"task"> | "description"> & {
  symbol: null;
};

export function toRow(part: Part): PartRow {
  const { id, kind, parentId, title } = part;
  const { image = null, ...shown } = part.symbol ?? {};
  const symbol = part.symbol && (shown as Symbol_);
  const row = {
    ...{ id, kind, parentId, title },
    symbolImage: image?.content ?? null,
    symbolImageType: image?.contentType ?? null,
  };
  if (part.kind === "page") {
    const { labels, fields, page } = part;
    return {
      ...row,
      format: page.formatVersion,
      details: { labels, fields, symbol } satisfies PageDetails,
      content: JSON.stringify(page),
    };
  }
  if (part.kind === "task") {
    const { labels, type, priority, milestone, fields, section } = part;
    const { blockedBy, files, created, description } = part;
    return {
      ...row,
      format: TEMPLATE_FORMAT_VERSION,
      details: {
        ...{ labels, type, priority, milestone, fields, section },
        ...{ blockedBy, files, created, symbol: null },
      } satisfies TaskDetails,
      content: JSON.stringify(description),
    };
  }
  if (part.kind === "base_app") {
    const { description, app } = part;
    return {
      ...row,
      format: app.version,
      details: { description, symbol } satisfies AppDetails,
      content: JSON.stringify(app),
    };
  }
  if (part.kind === "base_entries") {
    const { table, count, entries } = part;
    return {
      ...row,
      format: TEMPLATE_FORMAT_VERSION,
      details: { table, count, symbol: null } satisfies EntriesDetails,
      content: entries,
    };
  }
  if (part.kind !== "board") {
    return {
      ...row,
      format: TEMPLATE_FORMAT_VERSION,
      details: { symbol } satisfies { symbol: Symbol_ },
      content: JSON.stringify(part.kind === "base" ? part.base : part.place),
    };
  }
  const { look, elements } = part;
  return {
    ...row,
    format: BOARD_FORMAT,
    details: { look, symbol } satisfies BoardDetails,
    content: JSON.stringify(elements),
  };
}

/** Up to which format a content can be read. */
const NEWEST: Record<Part["kind"], number> = {
  page: FORMAT_VERSION,
  board: BOARD_FORMAT,
  task: TEMPLATE_FORMAT_VERSION,
  project: TEMPLATE_FORMAT_VERSION,
  teamspace: TEMPLATE_FORMAT_VERSION,
  base: TEMPLATE_FORMAT_VERSION,
  base_app: APP_FORMAT_VERSION,
  base_entries: TEMPLATE_FORMAT_VERSION,
};
/** Under which name a part has its content. */
const CONTENT: Record<Part["kind"], string> = {
  page: "page",
  board: "elements",
  task: "description",
  project: "place",
  teamspace: "place",
  base: "base",
  base_app: "app",
  base_entries: "entries",
};

type WithWorkflows = { rules?: unknown; workflows: PartWorkflow[] };
/** The workflows of a project or base in the form of today. False when a newer version has saved one. */
function readWorkflows(content: WithWorkflows, format: number): boolean {
  if (format < 3) {
    const { rules } = content as { rules: (PartRule | PartBaseRule)[] };
    content.workflows = rules.map(({ trigger, action, ...rest }) => ({
      ...rest,
      name: "",
      published: workflowOfRule({ trigger, action } as PartRule),
      draft: null,
    }));
    delete content.rules;
  }
  for (const workflow of content.workflows) {
    for (const key of ["published", "draft"] as const) {
      const read = workflow[key] && readWorkflow(workflow[key]);
      if (read && !read.ok) return false;
      workflow[key] = read && read.workflow;
    }
  }
  return true;
}

/** Null for what a newer version of the app has saved. */
export function readParts(format: number, rows: PartRow[]): Part[] | null {
  if (format > TEMPLATE_FORMAT_VERSION) return null;
  const parts: Part[] = [];
  for (const row of rows) {
    const { id, kind, parentId, title } = row;
    if (row.format > NEWEST[kind]) return null;
    const { symbol: shown, ...details } = row.details as
      | PageDetails
      | BoardDetails
      | TaskDetails
      | AppDetails
      | EntriesDetails
      | { symbol: Symbol_ };
    const image =
      row.symbolImage && row.symbolImageType
        ? { content: row.symbolImage, contentType: row.symbolImageType }
        : null;
    let content: unknown =
      kind === "base_entries" ? row.content : JSON.parse(row.content);
    if (kind === "base_app") {
      const read = readApp(content);
      if (!read.ok) return null;
      content = read.app;
    }
    if (row.format < 2 && (kind === "project" || kind === "teamspace")) {
      (content as PlaceContent).catalogs.lists = null;
    }
    const withWorkflows =
      kind === "base"
        ? (content as BaseContent)
        : kind === "project"
          ? (content as PlaceContent).project
          : null;
    if (withWorkflows && !readWorkflows(withWorkflows, row.format)) return null;
    parts.push({
      ...{ id, kind, parentId, title },
      symbol: shown && { ...shown, image },
      ...details,
      [CONTENT[kind]]: content,
    } as Part);
  }
  return parts;
}
