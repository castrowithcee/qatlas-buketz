import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { listMemberAgents } from "@/lib/agents/members";
import { listWorkspaceAgents } from "@/lib/agents/workspace";
import { listAgentTokens } from "@/lib/agents/workspace-tokens";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { SIGN_IN_PATH, TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getInstanceSetting } from "@/lib/instance-settings";
import { todayIn } from "@/lib/tasks/calendar-days";
import { listMembers } from "@/lib/workspaces/members";
import { Avatar } from "@/app/_ui/actor";
import { AppPage } from "@/app/_ui/app-page";
import { loadInstructions } from "@/app/_ui/instructions/load";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { accessText } from "../../../../konto/tokens/words";
import { KIND_ICONS } from "../../zugriffe/view";
import { NewWorkspaceAgentButton, WorkspaceAgentList } from "./agent-list";

export const metadata: Metadata = { title: "Agents – Buketz" };

export default async function WorkspaceAgentsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await requireSession();
  const requestHeaders = await headers();
  const result = await listWorkspaceAgents(requestHeaders, id);
  if (result.status === "unauthenticated") redirect(SIGN_IN_PATH);
  if (result.status === "totp_required") redirect(TOTP_SETUP_PATH);
  // Without the permission the page does not exist for this account.
  if (result.status !== "ok") notFound();

  const actor = await getSessionActor(requestHeaders);
  if (!actor) notFound();
  const [members, others, most, timeZone] = await Promise.all([
    listMembers(requestHeaders, id),
    listMemberAgents(requestHeaders, id),
    getInstanceSetting("api.limits"),
    getTimeZone(actor),
  ]);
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
  const agents = await Promise.all(
    result.agents.map(async (agent) => {
      const [tokens, instructions] = await Promise.all([
        listAgentTokens(requestHeaders, id, agent.id),
        loadInstructions(actor, { kind: "agent", id: agent.id }),
      ]);
      return {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        responsible: agent.responsible,
        hiddenPlaces: agent.hiddenPlaces,
        instructions,
        places: agent.places.map((place) => ({
          id: place.id,
          name: place.name,
          role: place.roleName,
          icon: KIND_ICONS[place.kind],
        })),
        tokens: (tokens.status === "ok" ? tokens.tokens : []).map((token) => {
          const places = [
            ...(token.scope?.projects ?? []),
            ...(token.scope?.teamspaces ?? []),
            ...(token.scope?.bases ?? []),
          ].map((place) => ({
            id: place.id,
            name: place.name ?? "Nicht mehr erreichbar",
          }));
          return {
            settings: {
              id: token.id,
              name: token.name,
              version: token.version,
              readOnly: token.readOnly,
              levels: token.levels,
              rights: token.rights,
              followsAgent: token.followsAgent,
              limits: token.limits,
              end: token.expiresAt && {
                date: day.format(token.expiresAt),
                isOver: token.expiresAt <= now,
              },
              places,
            },
            prefix: `${token.prefix}…`,
            rights: accessText(token),
            scope: token.followsAgent
              ? "Alle Orte, auch künftige"
              : places.map(({ name }) => name).join(", ") || "Noch kein Ort",
            issuedBy: token.issuedBy?.name ?? null,
            unreachedPlaces: token.unreachedPlaces,
            used: token.lastUsedAt ? date.format(token.lastUsedAt) : "nie",
            revoked: token.revokedAt && date.format(token.revokedAt),
          };
        }),
      };
    }),
  );
  const shared = {
    workspaceId: id,
    accountId: session.user.id,
    people:
      members.status === "ok"
        ? members.members.map(({ userId, name }) => ({ id: userId, name }))
        : [],
  };
  return (
    <AppPage title="Agents" action={<NewWorkspaceAgentButton {...shared} />}>
      <p className="text-muted text-sm">
        Ein Agent des Workspace gehört keiner Person und hat eigene Rollen. Eine
        Person ist für ihn verantwortlich.
      </p>
      <WorkspaceAgentList
        {...shared}
        agents={agents}
        most={most}
        today={todayIn(timeZone, now)}
      />
      {others.status === "ok" && others.agents.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Agents von Mitgliedern</h2>
          <SettingsList label="Agents von Mitgliedern">
            {others.agents.map((agent) => (
              <SettingsRow
                key={agent.id}
                icon={<Avatar name={agent.name} agent />}
                title={agent.name}
              >
                <span>Für {agent.account.name}</span>
              </SettingsRow>
            ))}
          </SettingsList>
        </section>
      )}
    </AppPage>
  );
}
