import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";

/** The transaction that withActingAccount and query take part in. Internal to this folder. */
export type SharedTransaction = {
  actor: Actor;
  client: PoolClient;
  open: boolean;
  atEnd: (() => Promise<void>)[];
};
export const sharedTransaction = new AsyncLocalStorage<
  SharedTransaction | undefined
>();
