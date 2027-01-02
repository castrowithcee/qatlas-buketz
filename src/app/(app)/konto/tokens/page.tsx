import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getSessionActor } from "@/lib/auth/access";
import { readAuthEnv } from "@/lib/auth/config";
import { requireSession } from "@/lib/auth/page";
import { getInstanceSetting } from "@/lib/instance-settings";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { listAgents } from "@/lib/agents";
import { listConnections } from "@/lib/assistants";
import { PROVIDERS } from "@/lib/assistants/catalog";
import { assistantServer } from "@/lib/assistants/provider";
import { reachOf } from "@/lib/assistants/reachable";
import { listBlockedAssistants } from "@/lib/assistants/settings";
import { todayIn } from "@/lib/tasks/calendar-days";
import {
  listApiTokens,
  listScopeOptions,
  type ApiTokenSummary,
  type TokenScope,
} from "@/lib/tokens";
import { AppPage } from "@/app/_ui/app-page";
import { WORKSPACE_COOKIE } from "@/app/_ui/device-prefs";
import { Notice } from "@/app/_ui/form";
import { FrameMessages } from "@/i18n/frame-messages";
import { loadInstructions } from "@/app/_ui/instructions/load";
import { NewAgentButton } from "./agent-forms";
import { AssistantCards } from "./assistant-cards";
import { ConnectAssistant } from "./connect-assistant";
import { StartSentence } from "./start-sentence";
import { TokenTable } from "./token-table";
import { accessText, GONE } from "./words";

export const metadata: Metadata = { title: "Agents und Tokens – Qatlas One" };

/** Null for a token without a restriction. */
function scopeText(scope: TokenScope | null): string | null {
  if (!scope) return null;
  return [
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
  const lastWorkspaceId =
    (await cookies()).get(WORKSPACE_COOKIE)?.value ?? null;
  const [agents, result, connected, options, most, timeZone, kept] =
    await Promise.all([
      listAgents(requestHeaders),
      listApiTokens(requestHeaders),
      listConnections(requestHeaders),
      listScopeOptions(requestHeaders),
      getInstanceSetting("api.limits"),
      getTimeZone({ accountId: session.user.id }),
      listBlockedAssistants(requestHeaders),
    ]);
  const actor = await getSessionActor(requestHeaders);
  const instructions = new Map(
    agents.status === "ok" && actor
      ? await Promise.all(
          agents.agents.map(
            async ({ id }) =>
              [
                id,
                await loadInstructions(actor, { kind: "agent", id }),
              ] as const,
          ),
        )
      : [],
  );
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const day = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone,
  });
  const now = new Date();
  /** What a token and a connection show alike. */
  const rowOf = (token: ApiTokenSummary) => ({
    id: token.id,
    agent: token.agent,
    scope: scopeText(token.scope),
    rights: `${accessText(token)}${token.excludesPersonal ? " · Ohne persönliche Bereiche" : ""}`,
    created: date.format(token.createdAt),
    used: token.lastUsedAt ? date.format(token.lastUsedAt) : "nie",
    revoked: token.revokedAt && date.format(token.revokedAt),
  });
  const settingsOf = (token: ApiTokenSummary) => ({
    id: token.id,
    name: token.name,
    version: token.version,
    readOnly: token.readOnly,
    levels: token.levels,
    chat: token.chat,
    rights: token.rights,
    excludesPersonal: token.excludesPersonal,
    scope: token.scope,
    limits: token.limits,
    end: token.expiresAt && {
      date: day.format(token.expiresAt),
      isOver: token.expiresAt <= now,
    },
  });
  const { publicUrl } = readAuthEnv();
  // Null where nobody can sign in, then a token is the only way.
  const server = assistantServer(publicUrl);
  const reach = server && (await reachOf(publicUrl));
  const blocked = kept.status === "ok" ? kept.blocked : {};
  /** Those that keep the provider of this key out. */
  const keeping = (key: string | undefined) =>
    Object.keys(blocked).filter((id) => key && blocked[id]!.includes(key));
  const offeredIds =
    options.status === "ok" ? options.workspaces.map(({ id }) => id) : [];
  // The workspace somebody comes from, else the first.
  const here = offeredIds.find((id) => id === lastWorkspaceId) ?? offeredIds[0];
  return (
    <AppPage title="Agents und Tokens" action={<NewAgentButton />}>
      <p className="text-muted text-sm">
        Ein Agent arbeitet in deinem Namen über die API, höchstens mit deinen
        eigenen Rechten. Seine Tokens gehören zu ihm. Die Liste gehört zu deinem
        Konto, nicht zu einem Workspace.
      </p>
      {server && reach && connected.status === "ok" && (
        <AssistantCards
          address={server.resource}
          reach={reach}
          providers={PROVIDERS.map(({ key }) => {
            const own = connected.connections.filter(
              (one) => !one.revokedAt && one.assistant?.key === key,
            );
            const used = own
              .flatMap((one) => (one.lastUsedAt ? [+one.lastUsedAt] : []))
              .sort((a, b) => b - a)[0];
            const closed = keeping(key);
            return {
              key,
              connectionIds: own.map(({ id }) => id),
              used: used === undefined ? "nie" : date.format(used),
              blockedHere: !!here && closed.includes(here),
              // Without any workspace there is none that keeps it out.
              offered:
                offeredIds.length === 0 ||
                offeredIds.some((id) => !closed.includes(id)),
            };
          })}
        />
      )}
      {options.status !== "ok" && (
        <Notice tone="error">
          Deine Workspaces konnten nicht geladen werden.
        </Notice>
      )}
      {agents.status === "ok" &&
      result.status === "ok" &&
      connected.status === "ok" ? (
        <FrameMessages more={["connections"]}>
          <TokenTable
            agents={agents.agents.map(({ id, name, description }) => ({
              id,
              name,
              description,
              instructions: instructions.get(id),
            }))}
            offered={
              options.status === "ok"
                ? {
                    accountId: session.user.id,
                    accountName: session.user.name,
                    workspaces: options.workspaces,
                    lastWorkspaceId,
                    most,
                    today: todayIn(timeZone, now),
                  }
                : null
            }
            connections={connected.connections.map((connection) => ({
              ...rowOf(connection),
              assistant: connection.assistant?.name ?? null,
              name: connection.name,
              blocked: keeping(connection.assistant?.key),
              settings: settingsOf(connection),
            }))}
            tokens={result.tokens.map((token) => ({
              ...rowOf(token),
              name: token.name,
              prefix: `${token.prefix}…`,
              limits: limitsText(token.limits),
              settings: settingsOf(token),
            }))}
          />
        </FrameMessages>
      ) : (
        <Notice tone="error">
          Die Agents und Tokens konnten nicht geladen werden.
        </Notice>
      )}
      <StartSentence origin={readAuthEnv().publicUrl.origin} />
      {!server && <ConnectAssistant origin={publicUrl.origin} />}
    </AppPage>
  );
}
