import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { requireSession } from "@/lib/auth/page";
import { getInstanceSetting } from "@/lib/instance-settings";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { listAgents } from "@/lib/agents";
import { listApiTokens, listScopeOptions, type TokenScope } from "@/lib/tokens";
import { AppPage } from "@/app/_ui/app-page";
import { Notice } from "@/app/_ui/form";
import { NewAgentButton } from "./agent-forms";
import { TokenTable } from "./token-table";

export const metadata: Metadata = { title: "Agents und Tokens – Buketz" };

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
  const session = await requireSession();
  const requestHeaders = await headers();
  const [agents, result, options, most, timeZone] = await Promise.all([
    listAgents(requestHeaders),
    listApiTokens(requestHeaders),
    listScopeOptions(requestHeaders),
    getInstanceSetting("api.limits"),
    getTimeZone({ accountId: session.user.id }),
  ]);
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  return (
    <AppPage title="Agents und Tokens" action={<NewAgentButton />}>
      <p className="text-muted text-sm">
        Ein Agent arbeitet in deinem Namen über die API, höchstens mit deinen
        eigenen Rechten. Seine Tokens gehören zu ihm.
      </p>
      {options.status !== "ok" && (
        <Notice tone="error">
          Deine Workspaces konnten nicht geladen werden.
        </Notice>
      )}
      {agents.status === "ok" && result.status === "ok" ? (
        <TokenTable
          agents={agents.agents.map(({ id, name, description }) => ({
            id,
            name,
            description,
          }))}
          offered={
            options.status === "ok"
              ? {
                  accountName: session.user.name,
                  workspaces: options.workspaces,
                  most,
                }
              : null
          }
          tokens={result.tokens.map((token) => ({
            id: token.id,
            name: token.name,
            agent: token.agent,
            prefix: `${token.prefix}…`,
            scope: `${token.readOnly ? "Nur lesen" : "Lesen und schreiben"}: ${scopeText(token.scope, token.excludesPersonal)}`,
            limits: limitsText(token.limits),
            created: date.format(token.createdAt),
            used: token.lastUsedAt ? date.format(token.lastUsedAt) : "nie",
            revoked: token.revokedAt && date.format(token.revokedAt),
          }))}
        />
      ) : (
        <Notice tone="error">
          Die Agents und Tokens konnten nicht geladen werden.
        </Notice>
      )}
    </AppPage>
  );
}
