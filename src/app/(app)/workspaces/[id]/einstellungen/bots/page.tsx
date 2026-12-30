import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { TurnstileKeys } from "@/app/_ui/bot-protection/turnstile-keys";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getWorkspaceBotProtection } from "@/lib/workspaces/bot-protection";
import {
  chooseProtectionAction,
  removeKeysAction,
  saveKeysAction,
} from "./actions";
import { ProtectionChoice } from "./protection-choice";

export const metadata: Metadata = { title: "Schutz vor Bots – Qatlas One" };

export default async function WorkspaceBotsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  const found = actor && (await getWorkspaceBotProtection(actor, id));
  if (found?.status === "totp_required") redirect(TOTP_SETUP_PATH);
  if (found?.status !== "ok") notFound();
  const { protection, version, keys, hostname, action } = found;
  return (
    <AppPage title="Schutz vor Bots">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Schutz</h2>
        <p className="text-muted text-sm">
          Gilt für Formulare und Anmeldungen aller Apps. Eine App kann im
          Fenster „Zugang“ davon abweichen.
        </p>
        <ProtectionChoice
          {...{ protection, version }}
          hasKeys={keys !== null}
          choose={chooseProtectionAction.bind(null, id)}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Cloudflare Turnstile</h2>
        <TurnstileKeys
          info={{ keys, hostname, action }}
          version={String(version)}
          reach="Er gilt für alle Apps."
          loss="Ab sofort schützt Qatlas One alle Formulare und Anmeldungen selbst, auch bei Apps, die Cloudflare Turnstile gewählt haben."
          save={saveKeysAction.bind(null, id)}
          remove={removeKeysAction.bind(null, id)}
        />
      </section>
    </AppPage>
  );
}
