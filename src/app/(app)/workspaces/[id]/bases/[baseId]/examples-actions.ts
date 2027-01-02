"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { endBaseExamples } from "@/lib/bases";
import { whyNot } from "../entry-target";
import type { EndExamples } from "./examples-notice";

const INPUT = z.tuple([z.guid(), z.boolean()]);

const counted = (count: number) =>
  count === 1
    ? "1 Beispieleintrag liegt"
    : `${count.toLocaleString("de-DE")} Beispieleinträge liegen`;

function deletedText(deleted: number, kept: number): string {
  if (deleted + kept === 0) return "Hier gibt es keine Beispiele mehr.";
  const stays =
    kept === 1
      ? "1 Beispiel ist geblieben, weil es inzwischen geändert oder verknüpft wurde."
      : `${kept.toLocaleString("de-DE")} Beispiele sind geblieben, weil sie inzwischen geändert oder verknüpft wurden.`;
  return [
    ...(deleted > 0 ? [`${counted(deleted)} jetzt im Papierkorb.`] : []),
    ...(kept > 0 ? [stays] : []),
  ].join(" ");
}

const refused = (message: string) => ({ ok: false, message });

/** Deletes the examples of a base or keeps them. The notice of them is gone for everybody then. */
export async function endExamplesAction(
  baseId: string,
  deletes: boolean,
): ReturnType<EndExamples> {
  const actor = await getSessionActor(await headers());
  if (!actor)
    return refused("Du bist nicht mehr angemeldet. Lade die Seite neu.");
  const input = INPUT.safeParse([baseId, deletes]);
  if (!input.success)
    return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  const [id, isWanted] = input.data;
  const result = await endBaseExamples(actor, id, { deletes: isWanted });
  // Also after a refusal: whoever sees the notice then sees what holds now.
  refresh();
  if (result.status !== "ended") {
    return refused(
      result.status === "not_found"
        ? "Diese Base gibt es nicht mehr, oder du siehst sie nicht."
        : whyNot(result.status),
    );
  }
  return {
    ok: true,
    message: isWanted
      ? deletedText(result.deleted, result.kept)
      : "Die Beispiele bleiben als gewöhnliche Einträge stehen.",
  };
}
