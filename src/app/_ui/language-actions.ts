"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { setLanguage } from "@/lib/accounts/language";
import { getSessionActor } from "@/lib/auth/access";

/** Keeps the language for the account. False without one, or for a value that is none of the app. */
export async function saveLanguageAction(locale: string): Promise<boolean> {
  const actor = await getSessionActor(await headers());
  if (actor === null || !(await setLanguage(actor, locale))) return false;
  // Also the root layout, which names the language of the document.
  revalidatePath("/", "layout");
  return true;
}
