import type { AppEntry, AppPerson } from "@/lib/apps";
import {
  API_V1_PREFIX,
  editLinkPath,
  publicAppDataPath,
  WITHOUT_ACCOUNT_ID,
} from "@/lib/auth/routes";
import type { Choices } from "../entry-form/answers";
import { publicForm } from "../entry-form/public-form";
import { jsonOf, sendForm } from "../entry-form/send";
import { inTurn } from "../in-turn";
import type { AppData, AppEdit, AskedEntries } from "./data";
import { pageInputsKey } from "./inputs";

const ENTRY_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Page = { data: AppEntry[]; nextCursor: string | null };

/** Null for everything that is not there for the account. */
const ask = <T>(
  path: string,
  signal: AbortSignal,
  onGone?: () => void,
): Promise<T | null> =>
  inTurn(async () => {
    signal.throwIfAborted();
    const response = await fetch(path, { signal });
    if (response.status === 404) {
      onGone?.();
      return null;
    }
    if (!response.ok) throw new Error(`The app answered ${response.status}`);
    return (await response.json()) as T;
  });

function queryOf({ limit, cursor, filter, sort = [], q }: AskedEntries) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  if (filter) query.set("filter", JSON.stringify(filter));
  if (sort.length > 0) {
    query.set("sort", sort.map(({ fieldId }) => `values.${fieldId}`).join());
    query.set(
      "order",
      sort.map(({ descending }) => (descending ? "desc" : "asc")).join(),
    );
  }
  if (q) query.set("q", q);
  return query;
}

/** The keys of changes that had no answer yet: the server does nothing twice for the same one. */
const keys = new Map<string, string>();

async function send(path: string, body: string): ReturnType<AppEdit["change"]> {
  const request = `${path} ${body}`;
  const key = keys.get(request) ?? crypto.randomUUID();
  keys.set(request, key);
  const response = await fetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body,
  });
  const { status } = response;
  if (![200, 400, 403, 404, 409].includes(status)) {
    throw new Error(`The app answered ${status}`);
  }
  const answer = (await response.json()) as {
    entry?: AppEntry | null;
    error?: { entry?: AppEntry };
  };
  keys.delete(request);
  if (status === 200) return { status: "changed", entry: answer.entry ?? null };
  const entry = answer.error?.entry;
  if (status === 409 && entry) return { status: "conflict", entry };
  return { status: status === 400 ? "invalid" : "refused" };
}

async function press(path: string): ReturnType<NonNullable<AppEdit["press"]>> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
  const { status } = response;
  if (status === 404) return { status: "gone" };
  if (status === 403) return { status: "forbidden" };
  const { id, error } = await jsonOf(response);
  if (error?.code === "button_unavailable") return { status: "unavailable" };
  if (status !== 200 || !id) throw new Error(`The app answered ${status}`);
  return { status: "pressed", runId: id };
}

/** What there is to be read at this address of a page of an app, whose paths go on as in the API. */
export function readAppData(
  page: string,
  /** Something is not there, or not any more. */
  onGone?: () => void,
): AppData {
  const placeOf = (blockId: string | null) =>
    blockId === null ? page : `${page}/blocks/${blockId}`;
  return {
    async entries(blockId, asked, signal) {
      const found = await ask<Page>(
        `${placeOf(blockId)}/entries?${queryOf(asked)}`,
        signal,
        onGone,
      );
      return found && { items: found.data, next: found.nextCursor };
    },
    async entry(entryId, signal) {
      // An address can name anything.
      if (!ENTRY_ID.test(entryId)) return null;
      return ask(`${page}/entries/${entryId}`, signal, onGone);
    },
    summary: (blockId, signal) =>
      ask(`${placeOf(blockId)}/entries/summary`, signal, onGone),
    chart: (blockId, signal) =>
      ask(`${placeOf(blockId)}/chart`, signal, onGone),
    fileUrl: (blockId, entryId, fileId) =>
      `${placeOf(blockId)}/entries/${entryId}/files/${fileId}/content`,
  };
}

/** Null when the form is not there, or takes nothing from the account. */
const choicesBelow =
  (blockOf: (blockId: string) => string): NonNullable<AppEdit["choices"]> =>
  async (blockId, fieldId, q, signal) => {
    const query = new URLSearchParams(q ? { q } : {});
    const response = await fetch(
      `${blockOf(blockId)}/fields/${fieldId}/choices?${query}`,
      { signal },
    );
    if (response.status === 403 || response.status === 404) return null;
    if (!response.ok) throw new Error(`The app answered ${response.status}`);
    return (await response.json()) as Choices;
  };

/** What everybody gets of a public app on one of its pages, and its forms. address is where the app is now. */
export function publicAppData(
  { id: appId, address }: { id: string; address: string },
  pageId: string,
): AppData {
  const page = `${publicAppDataPath(appId)}/pages/${pageId}`;
  const block = (blockId: string) => `${page}/blocks/${blockId}`;
  function newForm(blockId: string) {
    const { own, ...form } = publicForm(block(blockId));
    const addressOf = (secret: string) =>
      new URL(
        editLinkPath(address, { pageId, blockId }, secret),
        window.location.origin,
      ).href;
    return { ...form, own: { ...own, addressOf } };
  }
  const held = new Map<string, ReturnType<typeof newForm>>();
  function formOf(blockId: string) {
    const form = held.get(blockId) ?? newForm(blockId);
    held.set(blockId, form);
    return form;
  }
  return {
    ...readAppData(page),
    forms: {
      inputsKey: pageInputsKey(WITHOUT_ACCOUNT_ID, appId, pageId),
      send: (blockId, values, key, proof) =>
        formOf(blockId).send(values, key, proof!),
      choices: choicesBelow(block),
      guard: (blockId) => formOf(blockId).guard,
      own: (blockId) => formOf(blockId).own,
    },
  };
}

/** What a published app shows of its entries on one of its pages. The server judges every request anew. */
export function apiAppData(
  appId: string,
  pageId: string,
  /** Whoever is signed in. */
  account: AppPerson,
  /** Whether the access of the account is that to edit. */
  canEdit = true,
): AppData {
  const page = `${API_V1_PREFIX}apps/${appId}/pages/${pageId}`;
  const block = (blockId: string) => `${page}/blocks/${blockId}`;
  const button = (blockId: string, entryId: string | null) =>
    `${block(blockId)}${entryId === null ? "" : `/entries/${entryId}`}`;
  const acts: Pick<AppEdit, "send" | "choices" | "press" | "run"> = {
    send: (blockId, values, key) =>
      sendForm(`${block(blockId)}/submissions`, values, key),
    choices: choicesBelow(block),
    press: (blockId, entryId) => press(`${button(blockId, entryId)}/press`),
    async run(blockId, entryId, runId) {
      const response = await fetch(`${button(blockId, entryId)}/runs/${runId}`);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`The app answered ${response.status}`);
      return await response.json();
    },
  };
  return {
    ...readAppData(page),
    ...(!canEdit && {
      lockedNote:
        "Hier kannst du gerade nichts absenden oder auslösen. Nötig ist der Zugang „Bearbeiten“.",
    }),
    edit: {
      ...(canEdit && acts),
      inputsKey: pageInputsKey(account.id, appId, pageId),
      account,
      change: (blockId, entryId, change) =>
        send(
          `${page}${blockId === null ? "" : `/blocks/${blockId}`}/entries/${entryId}`,
          JSON.stringify(change),
        ),
    },
  };
}
