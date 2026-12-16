import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import {
  DOCUMENT_TITLE_MAX_LENGTH,
  checkContent,
  normalizeDocumentTitle,
} from "./rules";

export * from "./rules";

/**
 * The documents of a project. Reading needs project.view, writing project.edit. Every change names
 * the version it is based on and adds a new one with its actor, nothing is overwritten.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Document = {
  id: string;
  projectId: string;
  title: string;
  type: string;
  version: number;
  /** Markdown, untrusted. */
  content: string;
  /** Calendar date of the current version in UTC. */
  updatedOn: string;
  // Who worked when is only shown with project.edit, null without it.
  createdBy: string | null;
  createdByToken: string | null;
  createdAt: string | null;
  updatedBy: string | null;
  updatedByToken: string | null;
  updatedAt: string | null;
};
export type DocumentField = keyof Document;
/** A document without its content, as writing and listing return it. */
export type DocumentSummary = Omit<Document, "content">;

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const forEditors = (value: string) =>
  `CASE WHEN app.has_project_permission(d.project_id, 'project.edit') THEN ${value} END`;

const FIELD_SQL: Record<DocumentField, string> = {
  id: "d.id",
  projectId: "d.project_id",
  title: "d.title",
  type: "d.type_id",
  version: "d.version",
  content: "v.content",
  updatedOn: "to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  createdBy: forEditors("d.created_by"),
  createdByToken: forEditors("d.created_by_token"),
  createdAt: forEditors(instant("d.created_at")),
  updatedBy: forEditors("v.created_by"),
  updatedByToken: forEditors("v.created_by_token"),
  updatedAt: forEditors(instant("v.created_at")),
};
const FIELDS = Object.keys(FIELD_SQL) as DocumentField[];
const SUMMARY_FIELDS = FIELDS.filter((field) => field !== "content");

const columns = (fields: readonly DocumentField[]) =>
  fields.map((field) => `${FIELD_SQL[field]} AS "${field}"`).join(", ");
const TABLES =
  "document d JOIN document_version v ON v.document_id = d.id AND v.number = d.version";

async function selectDocument(
  client: PoolClient,
  documentId: string,
  fields: readonly DocumentField[],
): Promise<Partial<Document> | null> {
  const result = await client.query<Partial<Document>>(
    `SELECT ${columns(fields)} FROM ${TABLES} WHERE d.id = $1`,
    [documentId],
  );
  return result.rows[0] ?? null;
}

/** The named fields of a document; null when the actor does not see its project. */
export function getDocument(
  actor: Actor,
  documentId: string,
  fields: readonly DocumentField[] = FIELDS,
): Promise<Partial<Document> | null> {
  if (!UUID.test(documentId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectDocument(client, documentId, fields),
  );
}

/** Sort key of the last entry of a page. */
export type DocumentCursor = { title: string; id: string };
export type DocumentPage = {
  items: Partial<DocumentSummary>[];
  /** Where the next page starts; null on the last page. */
  next: DocumentCursor | null;
};

// Only the start of the title, so that the cursor stays short.
const TITLE_KEY = "lower(left(d.title, 60))";

/** The documents of a project by title. Null when the actor does not see the project. */
export function listDocumentsPage(
  actor: Actor,
  projectId: string,
  input: {
    /** Only documents of one of these types. */
    types?: string[];
    limit: number;
    after: DocumentCursor | null;
    fields: readonly (keyof DocumentSummary)[];
  },
): Promise<DocumentPage | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return null;
    }
    // One extra row tells whether another page follows.
    const result = await client.query<{
      id: string;
      key: string;
      json: Partial<DocumentSummary>;
    }>(
      `SELECT d.id, ${TITLE_KEY} AS key,
              (SELECT row_to_json(f) FROM (SELECT ${columns(input.fields)}) f) AS json
         FROM ${TABLES}
        WHERE d.project_id = $1
          AND ($2::uuid[] IS NULL OR d.type_id = ANY ($2::uuid[]))
          AND ($3::text IS NULL OR (${TITLE_KEY}, d.id) > ($3::text, $4::uuid))
        ORDER BY ${TITLE_KEY}, d.id
        LIMIT $5`,
      [
        projectId,
        input.types ?? null,
        input.after?.title ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ json }) => json),
      next:
        last && result.rows.length > input.limit
          ? { title: last.key, id: last.id }
          : null,
    };
  });
}

/** Keys that are not set stay as they are. */
export type DocumentChange = {
  title?: string;
  type?: string;
  content?: string;
};

export type DocumentRefusal =
  | { status: "invalid"; field: string; message: string }
  | { status: "too_large" };

const INVALID_TYPE: DocumentRefusal = {
  status: "invalid",
  field: "type",
  message: "Not an active document type of this workspace.",
};

/** The normalized title, if one is given, or why title or content are refused. */
function checkInput({
  title: rawTitle,
  content,
}: DocumentChange): { status: "ok"; title?: string } | DocumentRefusal {
  const title =
    rawTitle === undefined ? undefined : normalizeDocumentTitle(rawTitle);
  if (title === null) {
    return {
      status: "invalid",
      field: "title",
      message: `The title is empty, longer than ${DOCUMENT_TITLE_MAX_LENGTH} characters or holds control characters.`,
    };
  }
  const checked = content === undefined ? "ok" : checkContent(content);
  if (checked === "too_large") return { status: "too_large" };
  if (checked === "not_storable") {
    return {
      status: "invalid",
      field: "content",
      message: "The content holds characters that cannot be stored.",
    };
  }
  return { status: "ok", title };
}

async function isActiveType(
  client: PoolClient,
  workspaceId: string,
  type: string,
): Promise<boolean> {
  if (!UUID.test(type)) return false;
  const result = await client.query(
    "SELECT id FROM document_type WHERE workspace_id = $1 AND id = $2 AND active",
    [workspaceId, type],
  );
  return result.rows.length === 1;
}

async function insertVersion(
  client: PoolClient,
  actor: Actor,
  version: {
    documentId: string;
    workspaceId: string;
    number: number;
    title: string;
    type: string;
    content: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO document_version
       (document_id, workspace_id, number, title, type_id, content, created_by, created_by_token)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      version.documentId,
      version.workspaceId,
      version.number,
      version.title,
      version.type,
      version.content,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
}

/** Records the change and returns the document as it is now. */
async function finish(
  client: PoolClient,
  workspaceId: string,
  documentId: string,
): Promise<DocumentSummary> {
  const document = (await selectDocument(
    client,
    documentId,
    SUMMARY_FIELDS,
  )) as DocumentSummary;
  await recordChange(client, {
    workspaceId,
    projectId: document.projectId,
    objectType: "document",
    objectId: document.id,
    kind: "upsert",
    version: document.version,
  });
  return document;
}

export type CreateDocumentResult =
  | { status: "created"; document: DocumentSummary }
  | { status: "not_found" | "forbidden" }
  | DocumentRefusal;

/** Creates a document in a project with its first version. */
export async function createDocument(
  actor: Actor,
  projectId: string,
  input: { title: string; type: string; content: string },
): Promise<CreateDocumentResult> {
  const checked = checkInput(input);
  if (checked.status !== "ok") return checked;
  const title = checked.title!;
  return withActingAccount(actor, async (client) => {
    const project = UUID.test(projectId)
      ? await client.query<{ workspaceId: string }>(
          `SELECT workspace_id AS "workspaceId" FROM project WHERE id = $1`,
          [projectId],
        )
      : null;
    if (!project?.rows[0]) return { status: "not_found" as const };
    const { workspaceId } = project.rows[0];
    if (
      !(await clientHasProjectPermission(client, projectId, "project.edit"))
    ) {
      return { status: "forbidden" as const };
    }
    if (!(await isActiveType(client, workspaceId, input.type))) {
      return INVALID_TYPE;
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO document
         (id, workspace_id, project_id, title, type_id, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        workspaceId,
        projectId,
        title,
        input.type,
        actor.accountId,
        actor.tokenId ?? null,
      ],
    );
    await insertVersion(client, actor, {
      documentId: id,
      workspaceId,
      number: 1,
      title,
      type: input.type,
      content: input.content,
    });
    return {
      status: "created" as const,
      document: await finish(client, workspaceId, id),
    };
  });
}

export type ChangeDocumentResult =
  | { status: "changed"; document: DocumentSummary }
  | { status: "not_found" | "forbidden" }
  | DocumentRefusal
  | VersionConflict;

/** Adds a version with what is given. Without an actual change there is no new one. */
export async function changeDocument(
  actor: Actor,
  documentId: string,
  change: DocumentChange & { version: number },
): Promise<ChangeDocumentResult> {
  const checked = checkInput(change);
  if (checked.status !== "ok") return checked;
  if (!UUID.test(documentId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const access = await client.query<{
      workspaceId: string;
      projectId: string;
    }>(
      `SELECT workspace_id AS "workspaceId", project_id AS "projectId" FROM document WHERE id = $1`,
      [documentId],
    );
    if (!access.rows[0]) return { status: "not_found" as const };
    const { workspaceId, projectId } = access.rows[0];
    if (
      !(await clientHasProjectPermission(client, projectId, "project.edit"))
    ) {
      return { status: "forbidden" as const };
    }
    const conflict = await lockVersion(
      client,
      "document",
      documentId,
      change.version,
    );
    if (conflict) return conflict;
    const { content: oldContent, ...before } = (await selectDocument(
      client,
      documentId,
      FIELDS,
    )) as Document;
    const title = checked.title ?? before.title;
    const type = change.type?.toLowerCase() ?? before.type;
    const content = change.content ?? oldContent;
    if (
      title === before.title &&
      type === before.type &&
      content === oldContent
    ) {
      return { status: "changed" as const, document: before };
    }
    // A type that became inactive can stay.
    if (
      type !== before.type &&
      !(await isActiveType(client, workspaceId, type))
    ) {
      return INVALID_TYPE;
    }
    const number = before.version + 1;
    await insertVersion(client, actor, {
      documentId,
      workspaceId,
      number,
      title,
      type,
      content,
    });
    await client.query(
      "UPDATE document SET title = $2, type_id = $3, version = $4 WHERE id = $1",
      [documentId, title, type, number],
    );
    return {
      status: "changed" as const,
      document: await finish(client, workspaceId, documentId),
    };
  });
}
