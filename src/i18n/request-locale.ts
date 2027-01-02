import { headers } from "next/headers";
import { cache } from "react";
import { getFrameChoices } from "@/lib/accounts/frame-choices";
import { optionalSession } from "@/lib/auth/page";
import { chooseLocale } from "./choose-locale";
import { readDefaultLocale } from "./default-locale";
import type { Locale } from "./locales";

/**
 * The language of the shown page. Pages for people without an account get no cookies from the proxy,
 * so nothing of an account is read for them.
 */
export const requestLocale = cache(async (): Promise<Locale> => {
  const session = await optionalSession();
  return chooseLocale({
    account: session ? (await getFrameChoices(session.user.id)).locale : null,
    acceptLanguage: (await headers()).get("accept-language"),
    instanceDefault: readDefaultLocale(),
  });
});
