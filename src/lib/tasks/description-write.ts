import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  findDescriptionBase,
  mergeDescription,
  prepareDescription,
  type DescriptionPlan,
  type DescriptionSource,
  type StoredChange,
} from "@/lib/pages/collab";
import {
  insertChange,
  insertCheckpoint,
  lockDescription,
  selectChangedBlocks,
  selectChanges,
  selectDescription,
} from "./description-sql";
import type { InvalidTask, TaskChange } from "./index";
import { DESCRIPTION_MAX_LENGTH, isDescription } from "./rules";

/**
 * Writing the description takes two steps, like the content of a page. The first one converts, which
 * can take seconds, so it belongs in front of the transaction. The second one joins the result with
 * what others stored meanwhile and stores it, under the locks of the task and of its description.
 * Both throw a ConversionError when there is no time for the conversion.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const invalid = (message: string): InvalidTask => ({
  status: "invalid",
  field: "description",
  message,
});
export const INVALID_DESCRIPTION = invalid(
  `The description is longer than ${DESCRIPTION_MAX_LENGTH} characters or holds characters that cannot be stored.`,
);

/** What the author of a text started from. */
export type DescriptionBase =
  | { revision: number }
  /** Only the version of the task is known: the likeliest of the revisions it had with it. */
  | { version: number }
  /** The text replaces what is there. */
  | "current";

export type DescriptionRefusal = {
  status:
    | "unknown_revision"
    /** The base is older than the day for which it is kept. */
    | "revision_expired"
    /** The change would remove or rebuild what others changed since its base. */
    | "block_conflict";
};

/** A text as a change of its base, which is a revision. */
export type PreparedDescription = {
  base: number;
  text: string;
  /** The first checkpoint, when the base is the text from before there was a log. */
  converted: Uint8Array | null;
  /** Null when the text is that of the base. */
  change: StoredChange | null;
  plan: DescriptionPlan | null;
};

type LoadedBase = {
  status: "ok";
  revision: number;
  source: DescriptionSource;
  /** Later ones that may be the base just as well, one per revision. */
  changes: Uint8Array[];
};

/** Needs the right to edit, others do not see the log. */
async function loadBase(
  client: PoolClient,
  taskId: string,
  base: DescriptionBase,
): Promise<LoadedBase | DescriptionRefusal> {
  let revision: number | undefined;
  const isGuess = base !== "current" && "version" in base;
  if (isGuess) {
    const { rows } = await client.query<{ version: number; oldest: number }>(
      `SELECT version, version_description_revision AS oldest FROM task WHERE id = $1`,
      [taskId],
    );
    if (rows[0]?.version !== base.version) {
      return { status: "revision_expired" };
    }
    revision = rows[0].oldest;
  } else if (base !== "current") {
    revision = base.revision;
  }
  const stored = await selectDescription(client, taskId, revision);
  if (!stored || (revision !== undefined && revision > stored.current)) {
    return { status: "unknown_revision" };
  }
  const { current, source, isBase } = stored;
  if (!source || !(isBase || isGuess)) return { status: "revision_expired" };
  const from = revision ?? current;
  const changes =
    isGuess && from < current
      ? await selectChanges(client, stored.id, from, current)
      : [];
  // The log was shortened since the version was read, and the task has a new one.
  if (isGuess && changes.length !== current - from) {
    return { status: "revision_expired" };
  }
  return { status: "ok", revision: from, source, changes };
}

type Failed = Extract<
  | Awaited<ReturnType<typeof prepareDescription>>
  | Awaited<ReturnType<typeof mergeDescription>>
  | Awaited<ReturnType<typeof findDescriptionBase>>,
  { ok: false }
>["error"];

function refuse(
  error: Exclude<Failed, { code: "block_conflict" }>,
): InvalidTask {
  switch (error.code) {
    case "invalid_state":
      throw new Error("The stored description cannot be read");
    case "newer_format":
      return invalid(
        "The description was written by a newer version of the app and can only be read.",
      );
    case "page_too_large":
      return INVALID_DESCRIPTION;
  }
}

async function convert(
  { revision, source, changes }: LoadedBase,
  text: string,
): Promise<PreparedDescription | InvalidTask> {
  if (changes.length > 0 && "updates" in source) {
    const found = await findDescriptionBase({ oldest: source, changes, text });
    if (!found.ok) return refuse(found.error);
    const own = changes.slice(0, found.changes);
    source = { ...source, updates: [...source.updates, ...own] };
    revision += own.length;
  }
  const result = await prepareDescription({ base: source, text });
  if (!result.ok) return refuse(result.error);
  const { converted, change, plan } = result;
  return { base: revision, text, converted, change, plan };
}

/** A change of a task. With `descriptionRevision` its description leaves the version as it is. */
export type RevisedChange = TaskChange & {
  /** Needed for everything but a description with its revision. */
  version?: number;
  /** The revision of the description that the new one is based on. */
  descriptionRevision?: number;
};

export type PreparedTaskChange = {
  taskId: string;
  change: RevisedChange;
  /** Null when the description stays. */
  base: DescriptionBase | null;
  /** The description becomes a version of its own at once, as for an agent. */
  savesNow: boolean;
  /** Restores an older text, whose mentions nobody is told of again. */
  restores?: boolean;
  /** Null when it could not be prepared: a refusal, or a base that is still to come in a batch. */
  description: PreparedDescription | InvalidTask | null;
};

export type ChangeOptions = {
  /** For who knows it although the change counts for the version of the task. */
  base?: DescriptionBase;
  /** For what is no step of somebody who goes on writing. */
  savesNow?: boolean;
  restores?: boolean;
};

/** The first step of a change. It refuses nothing, the second one does. */
export async function prepareTaskChange(
  actor: Actor,
  taskId: string,
  change: RevisedChange,
  { base, savesNow = false, restores = false }: ChangeOptions = {},
): Promise<PreparedTaskChange> {
  const { version, description: text, descriptionRevision } = change;
  let from: DescriptionBase | null = null;
  if (text !== undefined) {
    if (descriptionRevision !== undefined)
      from = { revision: descriptionRevision };
    else from = base ?? (version === undefined ? null : { version });
  }
  const prepared = {
    // As the database writes it, because the key of the job is made from it.
    taskId: taskId.toLowerCase(),
    change,
    base: from,
    savesNow: savesNow || actor.tokenId !== undefined,
    restores,
    description: null,
  };
  if (!from || !UUID.test(taskId) || !isDescription(text!)) return prepared;
  const loaded = await withActingAccount(actor, (client) =>
    loadBase(client, taskId, from),
  );
  return loaded.status === "ok"
    ? { ...prepared, description: await convert(loaded, text!) }
    : prepared;
}

export type JoinedDescription = {
  status: "joined";
  /** Null when the description already is what it shall be. */
  write: {
    change: StoredChange;
    text: string;
    /** The text before. */
    replaced: string;
    checkpoint: Uint8Array | null;
  } | null;
};

/**
 * What a prepared text makes of the current description. Needs a lock on the row of the task and the
 * right to edit, and locks the description until the end of the transaction. Writes nothing yet.
 */
export async function joinDescription(
  client: PoolClient,
  { taskId, change: { description }, ...prepared }: PreparedTaskChange,
): Promise<JoinedDescription | DescriptionRefusal | InvalidTask> {
  let own = prepared.description;
  if (!own) {
    // In a batch the base may come from an operation before this one.
    const loaded = await loadBase(client, taskId, prepared.base!);
    if (loaded.status !== "ok") return loaded;
    own = await convert(loaded, description!);
  }
  if ("status" in own) return own;
  const { base, text, converted, change, plan } = own;
  if (!change) return { status: "joined", write: null };
  const head = await lockDescription(client, taskId);
  const replaced = head.text;
  if (head.revision === base) {
    const checkpoint = head.stateRevision === null ? converted : null;
    return { status: "joined", write: { change, text, replaced, checkpoint } };
  }
  const current = await selectDescription(client, taskId);
  const result = await mergeDescription({
    current: current!.source!,
    plan: plan!,
    changedBlocks: await selectChangedBlocks(client, taskId, base),
  });
  if (!result.ok) {
    const { error } = result;
    return error.code === "block_conflict"
      ? { status: "block_conflict" }
      : refuse(error);
  }
  // Two texts that are short enough on their own can be too long together.
  if (!isDescription(result.text)) return INVALID_DESCRIPTION;
  return {
    status: "joined",
    write: result.change && {
      change: result.change,
      text: result.text,
      replaced,
      checkpoint: null,
    },
  };
}

/** Stores what joinDescription made, in the same transaction. Returns the new revision. */
export async function writeDescription(
  client: PoolClient,
  actor: Actor,
  taskId: string,
  { change, text, checkpoint }: NonNullable<JoinedDescription["write"]>,
): Promise<number> {
  if (checkpoint) await insertCheckpoint(client, taskId, 0, checkpoint);
  return insertChange(client, actor, taskId, change, text);
}
