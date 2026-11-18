import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { requireSession } from "@/lib/auth/page";
import { listApiTokens } from "@/lib/tokens";
import { Notice } from "../../_ui/form";
import { CreateTokenForm, RevokeTokenForm } from "./token-forms";

export const metadata: Metadata = { title: "API-Tokens – Buketz" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "UTC",
});
const when = (value: Date | null) =>
  value ? `${date.format(value)} UTC` : "nie";

export default async function TokensPage() {
  await requireSession();
  const result = await listApiTokens(await headers());
  const tokens = result.status === "ok" ? result.tokens : [];
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col gap-6 p-6">
      <h1 className="text-2xl font-semibold">API-Tokens</h1>
      <p className="text-muted text-sm">
        Ein Token gibt einem Agenten oder einer Integration Zugang zur API, mit
        genau den Rechten deines Kontos. Du siehst es nur einmal, direkt nach
        dem Erzeugen. Tokens kannst du nur hier und nur angemeldet verwalten.
      </p>
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Neues Token</h2>
        <CreateTokenForm />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Deine Tokens</h2>
        {result.status !== "ok" ? (
          <Notice tone="error">Die Tokens konnten nicht geladen werden.</Notice>
        ) : tokens.length === 0 ? (
          <p className="text-muted text-sm">Noch keine Tokens.</p>
        ) : (
          <ul className="divide-line border-line divide-y rounded-md border">
            {tokens.map((token) => (
              <li
                key={token.id}
                className="flex items-start justify-between gap-3 p-3"
              >
                <div className="flex min-w-0 flex-col gap-0.5 text-sm">
                  <span className="font-medium break-all">{token.name}</span>
                  <span className="text-muted">
                    <code>{token.prefix}…</code>
                  </span>
                  <span className="text-muted">
                    Erzeugt {when(token.createdAt)}, zuletzt genutzt{" "}
                    {when(token.lastUsedAt)}
                  </span>
                  {token.revokedAt && (
                    <span className="text-muted">
                      Widerrufen {when(token.revokedAt)}
                    </span>
                  )}
                </div>
                {!token.revokedAt && <RevokeTokenForm tokenId={token.id} />}
              </li>
            ))}
          </ul>
        )}
      </section>
      <Link href="/" className="text-sm underline">
        Zurück
      </Link>
    </main>
  );
}
