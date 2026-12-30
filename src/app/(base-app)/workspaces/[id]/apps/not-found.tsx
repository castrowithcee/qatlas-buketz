import type { Metadata } from "next";
import { headers } from "next/headers";
import { Shell } from "@/app/_ui/form";
import { NotFoundText, notFoundTitle } from "@/app/_ui/not-found";
import { getSessionActor } from "@/lib/auth/access";
import { LostAppInputs } from "./lost-inputs";
import { SeenAsEnded } from "./seen-as-ended";

export const metadata: Metadata = { title: `${notFoundTitle} – Qatlas One` };

/** The same for every app that the account cannot open, with what it has entered in one that got lost. */
export default async function AppNotFound() {
  const actor = await getSessionActor(await headers());
  return (
    <Shell title={notFoundTitle}>
      {actor && <LostAppInputs accountId={actor.accountId} />}
      <SeenAsEnded />
      <NotFoundText />
    </Shell>
  );
}
