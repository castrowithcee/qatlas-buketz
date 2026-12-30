import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { TurnstileKeys } from "@/app/_ui/bot-protection/turnstile-keys";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { getSignInKeys } from "@/lib/instance-settings/sign-in-keys";
import { removeSignInKeysAction, saveSignInKeysAction } from "./actions";

export const metadata: Metadata = {
  title: "Schutz der Anmeldung – Qatlas One",
};

export default async function InstanceSignInPage() {
  const { user } = await requireInstanceAdmin();
  const found = await getSignInKeys(accountActor(user.id));
  if (found.status !== "ok") notFound();
  const { version, keys, hostname, action } = found;
  return (
    <AppPage title="Schutz der Anmeldung">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Schutz vor Bots</h2>
        <p className="text-muted text-sm">
          Gilt für die allgemeine Anmeldung von Qatlas One, ab dem dritten
          Fehlversuch. Apps folgen ihrem Workspace.
        </p>
        <p className="text-sm">
          {keys
            ? "Cloudflare Turnstile schützt die Anmeldung. Der Browser lädt dafür ein Skript von Cloudflare."
            : "Qatlas One schützt die Anmeldung unsichtbar auf dem eigenen Server, ohne fremden Dienst. Mit Schlüsseln von Cloudflare übernimmt das Cloudflare Turnstile."}
        </p>
        <p className="text-muted text-[0.8125rem]">
          Antwortet Cloudflare nicht, übernimmt der Schutz von Qatlas One.
          Niemand ist ausgesperrt.
        </p>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Cloudflare Turnstile</h2>
        <TurnstileKeys
          info={{ keys, hostname, action }}
          {...{ version }}
          reach="Er gilt für die Anmeldung unter dieser Adresse."
          loss="Ab sofort schützt Qatlas One die Anmeldung selbst."
          save={saveSignInKeysAction}
          remove={removeSignInKeysAction}
        />
      </section>
    </AppPage>
  );
}
