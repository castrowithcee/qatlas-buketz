import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { readConnectionRequest } from "@/lib/assistants";
import { listBlockedAssistants } from "@/lib/assistants/settings";
import { getSessionFor } from "@/lib/auth/access";
import {
  API_TOKENS_PATH,
  PAGE_QUERY_HEADER,
  SIGN_IN_PATH,
} from "@/lib/auth/routes";
import { actorLabel } from "@/lib/tasks/actor-label";
import { listScopeOptions } from "@/lib/tokens";
import { WORKSPACE_COOKIE } from "../_ui/device-prefs";
import { Notice } from "../_ui/form";
import { ConnectForm } from "./connect-form";
import { OtherAccount } from "./other-account";
import { connectErrorText, REFUSALS, targetOf } from "./words";

export const metadata: Metadata = {
  title: "Verbinden – Qatlas One",
  // The query is signed.
  referrer: "no-referrer",
};

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-5 px-4 py-6">
      <h1 className="text-xl font-semibold text-balance wrap-anywhere">
        {title}
      </h1>
      {children}
    </main>
  );
}

function Refused({ message }: { message: string }) {
  return (
    <Frame title="Assistent verbinden">
      <Notice tone="error">{message}</Notice>
      <Link
        href={API_TOKENS_PATH}
        className="min-h-target inline-flex items-center text-sm underline"
      >
        Zu Agents und Tokens
      </Link>
    </Frame>
  );
}

export default async function ConnectPage() {
  const requestHeaders = await headers();
  const query = requestHeaders.get(PAGE_QUERY_HEADER) ?? "";
  const session = await getSessionFor(requestHeaders);
  if (!session) redirect(query ? `${SIGN_IN_PATH}?${query}` : SIGN_IN_PATH);
  // Says nothing about the account, and nothing that came from outside is shown.
  const error = new URLSearchParams(query).get("error");
  if (error !== null) return <Refused message={connectErrorText(error)} />;

  const asked = await readConnectionRequest(requestHeaders, query);
  if (asked.status !== "ok")
    return <Refused message={REFUSALS[asked.status]} />;
  const options = await listScopeOptions(requestHeaders);
  if (options.status !== "ok") {
    return <Refused message={REFUSALS[options.status]} />;
  }
  const kept = await listBlockedAssistants(requestHeaders);
  if (kept.status !== "ok") return <Refused message={REFUSALS[kept.status]} />;
  const { workspaces } = options;
  const last = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const { name, provider, key } = asked.request.assistant;
  const blocked = workspaces
    .filter(({ id }) => kept.blocked[id]?.includes(key))
    .map(({ id }) => id);
  const open = workspaces.filter(({ id }) => !blocked.includes(id));
  const account = session.user.name;
  const shownAs = actorLabel({
    type: "agent",
    tokenName: name,
    account: { name: account },
  });
  return (
    <Frame title={`${name} möchte mit Qatlas One arbeiten`}>
      <p className="text-muted text-sm wrap-anywhere">
        Angemeldet als {account} ({session.user.email}). Danach geht es zurück
        zu {targetOf(asked.request.redirectUri)}.
      </p>
      <OtherAccount accountId={session.user.id} query={query} />
      <ConnectForm
        query={query}
        assistant={name}
        workspaces={workspaces}
        blocked={blocked}
        preset={(open.find(({ id }) => id === last) ?? open[0])?.id}
      >
        <p className="bg-raise text-muted rounded-box p-3 text-sm wrap-anywhere">
          Was {name} liest, geht an {provider}. In Qatlas One erscheint er als{" "}
          {shownAs}. Die Verbindung endet, wenn er 90 Tage nichts tut, und du
          kannst sie jederzeit trennen.
        </p>
      </ConnectForm>
    </Frame>
  );
}
