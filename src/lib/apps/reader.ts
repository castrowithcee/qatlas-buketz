import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { readPublic } from "@/lib/shares/public-access";

/**
 * Who reads an app: an account by its access, or everybody by the public state of the app. The database decides for
 * both, with functions of its own for each. What everybody gets, app.public_parts alone decides.
 */

export const WITHOUT_ACCOUNT: unique symbol = Symbol("without an account");
export type AppReader = Actor | typeof WITHOUT_ACCOUNT;
/** With whose eyes the app is read, undefined for those of the actor. */
export type AppEyes = string | typeof WITHOUT_ACCOUNT | undefined;

/** Everybody has connections of their own, so that many of them hold up nobody who is signed in. */
export const withReader = <T>(
  reader: AppReader,
  personId: string | undefined,
  fn: (client: PoolClient, eyes: AppEyes) => Promise<T>,
): Promise<T> =>
  reader === WITHOUT_ACCOUNT
    ? readPublic((client) => fn(client, WITHOUT_ACCOUNT))
    : withActingAccount(reader, (client) => fn(client, personId));

/**
 * A call of a function that reads an app as the actor, or of its other form that answers as it does the person or
 * everybody.
 */
export const readApp = (
  read: `app.${string}`,
  args: string[],
  values: unknown[],
  eyes: AppEyes,
) => {
  if (eyes === undefined) return { call: `${read}(${args.join()})`, values };
  if (eyes === WITHOUT_ACCOUNT) {
    return { call: `${read}_public(${args.join()})`, values };
  }
  return {
    call: `${read}_as(${[...args, `$${values.length + 1}`].join()})`,
    values: [...values, eyes],
  };
};
