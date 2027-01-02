"use server";

import { headers } from "next/headers";
import { setPhoneBar } from "@/lib/accounts/phone-bar";
import { getSessionActor } from "@/lib/auth/access";
import { barNames } from "./nav-entries";

/** Keeps the choice for the account. False without one, or for a value that cannot be kept. */
export async function savePhoneBarAction(areas: string[]): Promise<boolean> {
  const actor = await getSessionActor(await headers());
  return actor !== null && (await setPhoneBar(actor, areas, barNames()));
}
