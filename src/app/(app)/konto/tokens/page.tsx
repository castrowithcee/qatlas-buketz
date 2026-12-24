import type { Metadata } from "next";
import { headers } from "next/headers";
import { requireSession } from "@/lib/auth/page";
import { getInstanceSetting } from "@/lib/instance-settings";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { listApiTokens, listScopeOptions, type TokenScope } from "@/lib/tokens";
import { AppPage } from "@/app/_ui/app-page";
import { Notice } from "@/app/_ui/form";
import { CreateTokenForm, RevokeTokenForm } from "./token-forms";

export const metadata: Metadata = { title: "API-Tokens – Buketz" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "UTC",
});
const when = (value: Date | null) =>
  value ? `${date.format(value)} UTC` : "nie";

const GONE = "nicht mehr erreichbar";

function scopeText(
  scope: TokenScope | null,
  excludesPersonal: boolean,
): string {
  const without = excludesPersonal ? ", ohne persönliche Bereiche" : "";
  if (!scope) {
    return `Alle Workspaces, Projekte, Teamspaces und Bases${without}`;
  }
  const places = [
    ...scope.workspaces.map((w) => `Workspace ${w.name ?? GONE}`),
    ...scope.projects.map((p) =>
      p.name === null
        ? `Projekt ${GONE}`
        : `Projekt ${p.name} (Workspace ${p.workspaceName ?? GONE})`,
    ),
    ...scope.teamspaces.map((t) =>
      t.name === null
        ? `Teamspace ${GONE}`
        : `Teamspace ${t.name} (Workspace ${t.workspaceName ?? GONE})`,
    ),
    ...scope.bases.map(
      (b) => `Base ${b.name ?? GONE} (Workspace ${b.workspaceName ?? GONE})`,
    ),
    ...scope.personal.map((p) =>
      p.name === null
        ? `Persönlicher Bereich ${GONE}`
        : `${p.name} (Workspace ${p.workspaceName ?? GONE})`,
    ),
  ].join(", ");
  return `${places}${without}`;
}

/** Null without limits of its own. */
function limitsText(limits: TokenLimits): string | null {
  const parts = [
    limits.requests && `${limits.requests} Anfragen je Minute`,
    limits.changes && `${limits.changes} geänderte Objekte je Minute`,
    limits.concurrent && `${limits.concurrent} gleichzeitige Anfragen`,
  ].filter(Boolean);
  return parts.length > 0 ? `Höchstens ${parts.join(", ")}` : null;
}

export default async function TokensPage() {
  await requireSession();
  const requestHeaders = await headers();
  const [result, options, most] = await Promise.all([
    listApiTokens(requestHeaders),
    listScopeOptions(requestHeaders),
    getInstanceSetting("api.limits"),
  ]);
  const tokens = result.status === "ok" ? result.tokens : [];
  return (
    <AppPage title="API-Tokens">
      <p className="text-muted text-sm">
        Ein Token gibt einem Agenten oder einer Integration Zugang zur API, mit
        höchstens den Rechten deines Kontos. Du siehst es nur einmal, direkt
        nach dem Erzeugen. Tokens kannst du nur hier und nur angemeldet
        verwalten.
      </p>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Neues Token</h2>
        {options.status === "ok" ? (
          <CreateTokenForm workspaces={options.workspaces} most={most} />
        ) : (
          <Notice tone="error">
            Deine Workspaces konnten nicht geladen werden.
          </Notice>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Deine Tokens</h2>
        {result.status !== "ok" ? (
          <Notice tone="error">Die Tokens konnten nicht geladen werden.</Notice>
        ) : tokens.length === 0 ? (
          <p className="text-muted text-sm">Noch keine Tokens.</p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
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
                  <span className="break-words">
                    {token.readOnly ? "Nur lesen" : "Lesen und schreiben"}:{" "}
                    {scopeText(token.scope, token.excludesPersonal)}
                  </span>
                  {limitsText(token.limits) && (
                    <span>{limitsText(token.limits)}</span>
                  )}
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
    </AppPage>
  );
}
