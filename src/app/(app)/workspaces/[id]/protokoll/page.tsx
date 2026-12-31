import { workspaceAgentLabel } from "@/lib/tasks/actor-label";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTimeZone } from "@/lib/accounts/time-zone";
import {
  getAuditFilterChoices,
  getAuditLine,
  AUDIT_ACTIONS,
  AUDIT_CHANNELS,
  type AuditFilterChoices,
} from "@/lib/audit";
import {
  AUDIT_RETENTION_MAX_MONTHS,
  getAuditRetention,
} from "@/lib/audit/retention";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH, workspaceLogPath } from "@/lib/auth/routes";
import { hasWorkspacePermission } from "@/lib/permissions";
import { Avatar } from "@/app/_ui/actor";
import { AppPage } from "@/app/_ui/app-page";
import { AUDIT_ACTION_LABELS } from "@/app/_ui/audit-labels";
import { Icon, type IconName } from "@/app/_ui/icons";
import {
  EMPTY_STATE,
  isFiltered,
  logQuery,
  readLogState,
  type LogParams,
} from "@/app/_ui/log/address";
import type { LogFilter } from "@/app/_ui/log/log";
import { currentActor } from "../../../own-workspaces";
import {
  AUDIT_ALERT_MAX_CONTENTS,
  getAuditAlertThreshold,
  listAuditMutes,
} from "@/lib/audit/alerts";
import { AlertHints } from "./alert-hints";
import { readAlertHints } from "./alert-data";
import { AuditLog } from "./audit-log";
import { readLines, toRows } from "./data";
import { LogSettings } from "./log-settings";
import { AGENT, LOG_FILTERS, UUID } from "./query";

export const metadata: Metadata = { title: "Protokoll – Qatlas One" };

const PLACE_ICONS: Record<
  AuditFilterChoices["places"][number]["kind"],
  IconName
> = { project: "projects", teamspace: "knowledge", base: "database" };

const CHANNELS = { app: "In der App", api: "Über die API" };

function filtersOf({
  accounts,
  tokens,
  places,
}: AuditFilterChoices): LogFilter[] {
  return [
    {
      id: "person",
      name: "Person",
      icon: "account",
      options: [
        ...accounts.map(({ id, name, workspaceAgent }) => ({
          id,
          name: workspaceAgent ? workspaceAgentLabel(name) : name,
          sign: <Avatar name={name} id={id} agent={workspaceAgent} />,
        })),
        // The tokens of an agent of the workspace count with its account.
        ...tokens
          .filter(({ workspaceAgent }) => !workspaceAgent)
          .map(({ id, name, account }) => ({
            id: `${AGENT}${id}`,
            name: `Agent ‚${name}‘ für ${account}`,
            sign: <Avatar name={name} agent />,
          })),
      ],
    },
    {
      id: "art",
      name: "Art",
      icon: "filter",
      options: AUDIT_ACTIONS.map((id) => ({
        id,
        name: AUDIT_ACTION_LABELS[id].name,
      })),
    },
    {
      id: "ort",
      name: "Ort",
      icon: "projects",
      options: places.map(({ id, kind, name }) => ({
        id,
        name,
        sign: <Icon name={PLACE_ICONS[kind]} className="size-4" />,
      })),
    },
    {
      id: "kanal",
      name: "Kanal",
      icon: "globe",
      options: AUDIT_CHANNELS.map((id) => ({ id, name: CHANNELS[id] })),
    },
  ];
}

export default async function WorkspaceLogPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<LogParams>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  if (!actor || !UUID.test(id)) notFound();
  const retention = await getAuditRetention(actor, id);
  if (retention.status === "totp_required") redirect(TOTP_SETUP_PATH);
  if (retention.status !== "ok") notFound();
  const choices = await getAuditFilterChoices(actor, id);
  if (choices.status !== "ok") notFound();

  const query = await searchParams;
  const now = new Date().toISOString();
  const timeZone = await getTimeZone(actor);
  const path = workspaceLogPath(id);
  // A link to one line shows it alone and open, without search and filters.
  const { vorgang } = query;
  const single = typeof vorgang === "string" ? vorgang : undefined;
  const state = single ? EMPTY_STATE : readLogState(query, LOG_FILTERS);
  let first;
  if (single) {
    const found = UUID.test(single)
      ? await getAuditLine(actor, id, single)
      : null;
    first = {
      items:
        found?.status === "ok"
          ? await toRows(actor, id, [found.line], timeZone)
          : [],
      next: null,
    };
  } else {
    first = await readLines(actor, id, state, now, timeZone, null);
    if (!first) notFound();
  }
  const { months, version } = retention;
  // Only hides the control; the change checks the right itself.
  const isOwner = await hasWorkspacePermission(actor, id, "places.manage");
  const threshold = isOwner ? await getAuditAlertThreshold(actor, id) : null;
  const muted = isOwner ? await listAuditMutes(actor, id) : null;
  // Not above a search, nor above the line that "Ansehen" opens.
  const hints =
    single || isFiltered(state)
      ? null
      : await readAlertHints(actor, id, now, timeZone);

  return (
    <AppPage
      title="Protokoll"
      action={
        isOwner && (
          <LogSettings
            workspaceId={id}
            months={months}
            version={version}
            max={AUDIT_RETENTION_MAX_MONTHS}
            threshold={
              threshold?.status === "ok"
                ? { ...threshold, max: AUDIT_ALERT_MAX_CONTENTS }
                : null
            }
            mutes={muted?.status === "ok" ? muted.mutes : []}
          />
        )
      }
    >
      <div data-wide className="flex min-w-0 flex-col gap-3">
        {single && (
          <Link
            className="min-h-target inline-flex items-center self-start underline"
            href={path}
          >
            Alle Vorgänge
          </Link>
        )}
        {hints && <AlertHints workspaceId={id} {...hints} />}
        <AuditLog
          workspaceId={id}
          query={logQuery(state)}
          path={path}
          state={state}
          filters={filtersOf(choices)}
          columns={["Ort", "Kanal"]}
          first={first}
          openId={single}
          now={now}
          timeZone={timeZone}
          texts={{
            search: "Protokoll durchsuchen",
            one: "Vorgang",
            many: "Vorgänge",
            empty: single
              ? {
                  title: "Vorgang nicht gefunden",
                  text: "Diesen Vorgang gibt es nicht oder nicht mehr.",
                }
              : {
                  title: "Noch keine Vorgänge",
                  text: "Gelöschtes, Verschobenes und Änderungen an Rechten erscheinen hier.",
                },
            nothing: {
              title: "Nichts gefunden",
              text: "Kein Vorgang passt zu Suche und Filtern.",
            },
            older: "Ältere Einträge laden",
          }}
        />
        <p className="text-muted text-[0.8125rem]">
          {`Ältere Einträge werden nach ${months === 1 ? "1 Monat" : `${months} Monaten`} gelöscht.`}
        </p>
      </div>
    </AppPage>
  );
}
