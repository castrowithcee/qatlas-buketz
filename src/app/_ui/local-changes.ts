/**
 * Changes of pages and descriptions that the service has not confirmed, in IndexedDB. Never a whole page. Each open
 * page has a record of its own, so that two windows do not overwrite each other.
 */

const DATABASE = "buketz-pages";
const STORE = "unsaved";

export type LocalChange = {
  /** Of the open page that wrote it. */
  id: string;
  accountId: string;
  /** The ID of a page, or the name of the document of a description. */
  pageId: string;
  /** All of them as Yjs updates, in the order they were made. */
  updates: Uint8Array[];
  /** What was typed, for the case that the page can no longer be opened. */
  text: string;
  /** Counts how often the record was written. */
  round: number;
};

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => {
      // The browser may close it at any time, such as when site data is cleared.
      request.result.onclose = () => (database = null);
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  // A later try may work.
  database.catch(() => (database = null));
  return database;
}

/** Resolves once everything the work asked for is on the device. */
async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const transaction = (await open()).transaction(STORE, mode);
  const request = work(transaction.objectStore(STORE));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function find(accountId: string, pageId?: string) {
  const all = await run<LocalChange[]>("readonly", (store) => store.getAll());
  return all.filter(
    (it) =>
      it.accountId === accountId &&
      (pageId === undefined || it.pageId === pageId),
  );
}

async function removeAll(changes: LocalChange[]) {
  await Promise.all(changes.map(({ id }) => removeChange(id)));
}

export const readChanges = (accountId: string, pageId: string) =>
  find(accountId, pageId);

export async function writeChange(change: LocalChange): Promise<void> {
  await run("readwrite", (store) => store.put(change));
}

/** With `round` only as long as nobody has written it again since. */
export async function removeChange(id: string, round?: number) {
  await run<LocalChange | undefined>("readwrite", (store) => {
    const request = store.get(id);
    request.addEventListener("success", () => {
      if (round === undefined || request.result?.round === round) {
        store.delete(id);
      }
    });
    return request;
  });
}

export const removePageChanges = async (accountId: string, pageId: string) =>
  removeAll(await find(accountId, pageId));

/** Whether signing out would lose something. */
export const hasChanges = async (accountId: string) =>
  (await find(accountId)).length > 0;

export const removeAccountChanges = async (accountId: string) =>
  removeAll(await find(accountId));
