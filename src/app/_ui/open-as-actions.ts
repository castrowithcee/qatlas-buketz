"use server";

import { headers } from "next/headers";
import { setOpenAs } from "@/lib/accounts/open-as";
import { getSessionActor } from "@/lib/auth/access";

/** Keeps the choice for the account. False without one, or for a value that there is not. */
export async function saveOpenAsAction(openAs: string): Promise<boolean> {
  const actor = await getSessionActor(await headers());
  return actor !== null && (await setOpenAs(actor, openAs));
}
