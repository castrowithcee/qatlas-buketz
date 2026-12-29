"use client";

import { Fragment, type ReactNode } from "react";
import { Check, RadioRow, Select } from "@/app/_ui/choice";
import { Field, Notice } from "@/app/_ui/form";
import { Disclosure } from "@/app/_ui/section";
import { Named } from "@/app/_ui/symbol";
import type { TokenLimits } from "@/lib/rate-limit/values";
import type { ScopeOption } from "@/lib/tokens";
import {
  CHAT_LEVELS,
  isReadOnlyFromBefore,
  TOKEN_AREAS,
  TOKEN_LEVELS,
  TOKEN_RIGHT_SWITCHES,
  COMMON_RIGHTS,
  TOKEN_RIGHTS,
  type TokenAccess,
  type TokenArea,
} from "@/lib/tokens/levels";
import { TOKEN_NAME_MAX_LENGTH } from "@/lib/tokens/name";
import { AutomateHint } from "./automate-hint";
import {
  AREAS,
  CHAT_LEVEL_WORDS,
  LEVELS,
  LIMIT_FIELDS,
  READ_ONLY_FROM_BEFORE,
} from "./words";

const archivedText = ({ archived }: { archived: boolean }) =>
  archived ? " (archiviert)" : "";

/** By the names of the inputs. */
export type TokenValues = Record<string, string[]>;
export const EMPTY: TokenValues = Object.fromEntries(
  [
    "name",
    "expiry",
    "until",
    "access",
    ...TOKEN_AREAS.map((area) => `level.${area}`),
    "level.chat",
    ...TOKEN_RIGHTS.map((right) => `right.${right}`),
    "scope",
    "workspace",
    "project",
    "teamspace",
    "base",
    "personal",
    "excludesPersonal",
    ...LIMIT_FIELDS.map(([name]) => name),
  ].map((name) => [name, []]),
);

/** What the inputs of AccessFields show of a token. */
export function accessValues(access: TokenAccess): TokenValues {
  // Choosing levels for such a token starts from reading, so that nothing is widened by accident.
  const kept = isReadOnlyFromBefore(access);
  return {
    access: kept ? ["keep"] : [],
    ...Object.fromEntries(
      TOKEN_AREAS.map((area) => [
        `level.${area}`,
        [kept ? "read" : access.levels[area]],
      ]),
    ),
    "level.chat": [access.chat],
    ...Object.fromEntries(
      TOKEN_RIGHTS.map((right) => [
        `right.${right}`,
        access.rights[right] ? ["1"] : [],
      ]),
    ),
  };
}

/** What a new token starts with. */
export const NEW_ACCESS: TokenAccess = {
  readOnly: false,
  levels: { projects: "edit", knowledge: "edit", bases: "edit" },
  chat: "none",
  rights: { delete: true, export: false, import: false, automate: false },
};

const AREA_HINTS: Record<TokenArea, string> = {
  projects: "Projekte samt ihren Seiten, Dateien und Boards.",
  knowledge: "Teamspaces und persönliche Bereiche.",
  bases: "Bases samt ihren Apps.",
};
const NO_ACCESS = "Kein Zugriff";
const LEVEL_OPTIONS = TOKEN_LEVELS.map((id) => ({
  id,
  name: id === "none" ? NO_ACCESS : LEVELS[id],
}));
const CHAT_OPTIONS = CHAT_LEVELS.map((id) => ({
  id,
  name: id === "none" ? NO_ACCESS : CHAT_LEVEL_WORDS[id],
}));

/** Something in the restriction of a token that is not offered any more. name: of its input. */
export type Held = { name: string; id: string; label: string };

/** All that a person decides about a token, new or not. */
export function TokenFields({
  shown,
  workspaces,
  held = [],
  most,
  stored,
  readOnlyFromBefore = false,
  refusal,
  isConnection = false,
  blocked = [],
  expiry,
}: {
  /** The choice of how long it works. A connection has none. */
  expiry?: ReactNode;
  shown: TokenValues;
  workspaces: ScopeOption[];
  held?: Held[];
  /** What the instance allows a token. */
  most: Record<keyof TokenLimits, number>;
  /** The present limits of the token. */
  stored?: TokenLimits;
  /** The present state of the token, which can be kept but not chosen anew. */
  readOnlyFromBefore?: boolean;
  /** Workspaces that keep the assistant of this connection out: nothing of them can be chosen anew. */
  blocked?: string[];
  /** Of an assistant: it has no name and no limits of its own to choose. */
  isConnection?: boolean;
  /** invalid: names of the limits the message is about, or "scope", "levels" or "expiry". */
  refusal: { message: string; invalid?: string[] } | null;
}) {
  const chosen = (name: string, value: string) => ({
    name,
    value,
    defaultChecked: shown[name]!.includes(value),
  });
  const isListed = workspaces.length > 0 || held.length > 0;
  /** What is chosen already stays choosable, so that saving does not drop it. */
  const closed = (workspaceId: string, name: string, value: string) =>
    blocked.includes(workspaceId) && !shown[name]!.includes(value);
  const scopeRefused = refusal?.invalid?.includes("scope");
  const described = scopeRefused
    ? { "aria-invalid": true, "aria-describedby": "token-scope-error" }
    : {};
  const levelsRefused = refusal?.invalid?.includes("levels");
  const thing = isConnection ? "die Verbindung" : "das Token";
  return (
    <>
      {!isConnection && (
        <Field
          label="Wo läuft er?"
          name="name"
          defaultValue={shown.name![0]}
          placeholder="Zum Beispiel Laptop"
          autoComplete="off"
          maxLength={TOKEN_NAME_MAX_LENGTH}
          required
        />
      )}
      {expiry}
      <AccessFields {...{ shown, readOnlyFromBefore, refusal, isConnection }} />
      <fieldset className="flex min-w-0 flex-col">
        <legend className="text-sm">Umfang</legend>
        <Check {...chosen("excludesPersonal", "1")}>
          Ohne persönliche Bereiche
        </Check>
        <p className="text-muted pl-8 text-sm">
          Gilt für deinen eigenen Bereich und die, zu denen du eingeladen bist,
          samt ihren Projekten und Bases, auch für spätere. Zusammen mit der
          Auswahl eines persönlichen Bereichs, Projekts oder einer persönlichen
          Base geht das nicht.
        </p>
      </fieldset>
      <fieldset
        className="group/scope border-line rounded-box flex min-w-0 flex-col gap-1 border p-3"
        aria-describedby={described["aria-describedby"]}
      >
        <legend className="px-1 text-sm">Gilt für</legend>
        {isListed && (
          <RadioRow
            {...chosen("scope", "some")}
            {...described}
            label="Einzelne Workspaces oder Orte"
            detail="Nur was du hier ankreuzt."
          />
        )}
        <RadioRow
          {...chosen("scope", "all")}
          {...described}
          label="Alle Workspaces, auch künftige"
          detail="Alles, was du erreichst, auch was erst später dazukommt."
        />
        {scopeRefused && (
          <div id="token-scope-error">
            <Notice tone="error">{refusal!.message}</Notice>
          </div>
        )}
        {isListed && (
          <div className="flex flex-col gap-1 group-has-[input[value=all]:checked]/scope:hidden">
            <p className="text-muted text-sm">
              Wählst du einzelne Projekte, Teamspaces, Bases oder persönliche
              Bereiche, erreicht {thing} in deren Workspace nur diese. Zu einem
              ganzen Workspace gehört auch dein persönlicher Bereich darin.
            </p>
            {workspaces.map((workspace) => (
              <div key={workspace.id} className="flex flex-col">
                <Check
                  {...chosen("workspace", workspace.id)}
                  disabled={closed(workspace.id, "workspace", workspace.id)}
                >
                  <Named
                    kind="workspace"
                    id={workspace.id}
                    name={`Workspace ${workspace.name}`}
                  />
                </Check>
                {blocked.includes(workspace.id) && (
                  <p className="text-muted pl-8 text-sm">
                    Dieser Workspace erlaubt den Assistenten nicht.
                  </p>
                )}
                {workspace.projects.length +
                  workspace.teamspaces.length +
                  workspace.bases.length +
                  workspace.personal.length >
                  0 && (
                  <div className="flex flex-col pl-8">
                    {workspace.projects
                      .filter((project) => !project.personal)
                      .map((project) => (
                        <Check
                          key={project.id}
                          {...chosen("project", project.id)}
                          disabled={closed(workspace.id, "project", project.id)}
                        >
                          <Named
                            kind="project"
                            id={project.id}
                            name={`Projekt ${project.name}${archivedText(project)}`}
                          />
                        </Check>
                      ))}
                    {workspace.teamspaces.map((teamspace) => (
                      <Check
                        key={teamspace.id}
                        {...chosen("teamspace", teamspace.id)}
                        disabled={closed(
                          workspace.id,
                          "teamspace",
                          teamspace.id,
                        )}
                      >
                        <Named
                          kind="teamspace"
                          id={teamspace.id}
                          name={`Teamspace ${teamspace.name}${archivedText(teamspace)}`}
                        />
                      </Check>
                    ))}
                    {workspace.bases
                      .filter((base) => !base.personal)
                      .map((base) => (
                        <Check
                          key={base.id}
                          {...chosen("base", base.id)}
                          disabled={closed(workspace.id, "base", base.id)}
                        >
                          <Named
                            kind="base"
                            id={base.id}
                            name={`Base ${base.name}${archivedText(base)}`}
                          />
                        </Check>
                      ))}
                    {workspace.personal.map((area) => (
                      <Check
                        key={area.id}
                        {...chosen("personal", area.id)}
                        disabled={closed(workspace.id, "personal", area.id)}
                      >
                        {area.name}
                      </Check>
                    ))}
                    {workspace.projects
                      .filter((project) => project.personal)
                      .map((project) => (
                        <Check
                          key={project.id}
                          {...chosen("project", project.id)}
                          disabled={closed(workspace.id, "project", project.id)}
                        >
                          Persönliches Projekt {project.name}
                          {project.archived && " (archiviert)"}
                        </Check>
                      ))}
                    {workspace.bases
                      .filter((base) => base.personal)
                      .map((base) => (
                        <Check
                          key={base.id}
                          {...chosen("base", base.id)}
                          disabled={closed(workspace.id, "base", base.id)}
                        >
                          Persönliche Base {base.name}
                          {archivedText(base)}
                        </Check>
                      ))}
                  </div>
                )}
              </div>
            ))}
            {held.length > 0 && (
              <div className="flex flex-col">
                <p className="text-muted text-sm">
                  Das erreichst du nicht mehr. Es bleibt im Umfang, bis du es
                  abwählst, und lässt sich dann nicht wieder hinzufügen.
                </p>
                {held.map(({ name, id, label }) => (
                  <Check key={id} {...chosen(name, id)}>
                    {label}
                  </Check>
                ))}
              </div>
            )}
          </div>
        )}
      </fieldset>
      {!isConnection && <LimitFields {...{ shown, most, stored, refusal }} />}
      {refusal &&
        !scopeRefused &&
        !levelsRefused &&
        !refusal.invalid?.includes("expiry") && (
          <div id="token-error">
            <Notice tone="error">{refusal.message}</Notice>
          </div>
        )}
    </>
  );
}

/** The levels by area and the further rights. */
export function AccessFields({
  shown,
  readOnlyFromBefore = false,
  workspaceAgent = false,
  isConnection = false,
  refusal,
}: Pick<
  Parameters<typeof TokenFields>[0],
  "shown" | "readOnlyFromBefore" | "refusal" | "isConnection"
> & {
  /** The token is one of an agent of the workspace, which reaches no personal area. */
  workspaceAgent?: boolean;
}) {
  const chosen = (name: string, value: string) => ({
    name,
    value,
    defaultChecked: shown[name]!.includes(value),
  });
  const levelsRefused = refusal?.invalid?.includes("levels");
  return (
    <fieldset className="group/access border-line rounded-box flex min-w-0 flex-col gap-3 border p-3">
      <legend className="px-1 text-sm">Rechte</legend>
      {readOnlyFromBefore && (
        <div className="flex flex-col gap-1">
          <RadioRow
            {...chosen("access", "keep")}
            label={READ_ONLY_FROM_BEFORE}
            detail="Liest alles, was du darfst, auch das Protokoll, und ändert nichts. Neu wählen lässt sich das nicht."
          />
          <RadioRow
            {...chosen("access", "levels")}
            label="Stufen wählen"
            detail="Ersetzt den bisherigen Stand."
          />
        </div>
      )}
      <div className="group/levels flex flex-col gap-3 group-has-[input[value=keep]:checked]/access:hidden">
        <p className="text-muted text-sm">
          {workspaceAgent
            ? "Keine Stufe gibt mehr, als der Agent selbst darf."
            : "Keine Stufe gibt mehr, als du selbst darfst. Um in einem Bereich einen neuen Ort anzulegen, braucht es dort „Verwalten“. Was den ganzen Workspace betrifft, etwa Kataloge und Einstellungen, braucht „Verwalten“ in allen drei Bereichen."}
        </p>
        {TOKEN_AREAS.map((area) => (
          <div key={area} className="flex flex-col gap-1">
            <Select
              label={AREAS[area]}
              name={`level.${area}`}
              options={LEVEL_OPTIONS}
              defaultValue={shown[`level.${area}`]![0]}
              aria-invalid={levelsRefused || undefined}
              aria-describedby={`token-level-${area}-hint${levelsRefused ? " token-levels-error" : ""}`}
            />
            <p id={`token-level-${area}-hint`} className="text-muted text-sm">
              {workspaceAgent && area === "knowledge"
                ? "Teamspaces."
                : AREA_HINTS[area]}
            </p>
          </div>
        ))}
        {levelsRefused && (
          <div id="token-levels-error">
            <Notice tone="error">{refusal!.message}</Notice>
          </div>
        )}
        <div className="flex flex-col">
          {(isConnection || workspaceAgent ? COMMON_RIGHTS : TOKEN_RIGHTS).map(
            (right) => (
              <Fragment key={right}>
                <Check
                  {...chosen(`right.${right}`, "1")}
                  aria-describedby={
                    right === "automate" ? "token-automate-hint" : undefined
                  }
                >
                  {TOKEN_RIGHT_SWITCHES[right]}
                </Check>
                {right === "automate" && (
                  <AutomateHint id="token-automate-hint" />
                )}
              </Fragment>
            ),
          )}
          <p className="text-muted pl-8 text-sm group-has-[option:is([value=comment],[value=edit],[value=manage]):checked]/levels:hidden">
            „{TOKEN_RIGHT_SWITCHES.delete}“ und „{TOKEN_RIGHT_SWITCHES.import}“
            wirken erst, wenn ein Bereich mehr als „Lesen“ hat. „
            {TOKEN_RIGHT_SWITCHES.delete}“ gilt außerdem für eigene Nachrichten
            im Chat. Deine Einstellung bleibt gespeichert.
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Select
          label="Chat"
          name="level.chat"
          options={CHAT_OPTIONS}
          defaultValue={shown["level.chat"]![0]}
          aria-invalid={levelsRefused || undefined}
          aria-describedby={`token-level-chat-hint${levelsRefused ? " token-levels-error" : ""}`}
        />
        <p id="token-level-chat-hint" className="text-muted text-sm">
          {workspaceAgent
            ? "Channels, zu denen der Agent eingeladen ist, und die seiner Orte. Einen privaten Channel nur, solange auch darin ist, wer das Token erstellt hat."
            : "Channels der ganzen Workspaces im Umfang und die der einzelnen Projekte und Teamspaces darin. Direktnachrichten bleiben immer außen vor."}{" "}
          Mit „{CHAT_LEVEL_WORDS.write}“ schreibt und reagiert der Agent unter
          seinem Namen.
        </p>
      </div>
    </fieldset>
  );
}

/** The limits of its own that a token can have. */
export function LimitFields({
  shown,
  most,
  stored,
  refusal,
}: Pick<
  Parameters<typeof TokenFields>[0],
  "shown" | "most" | "stored" | "refusal"
>) {
  return (
    <Disclosure
      summary="Grenzen enger setzen (optional)"
      summaryClass="flex text-sm"
      reveal={LIMIT_FIELDS.some(([name]) => shown[name]!.length > 0)}
    >
      <p id="token-limits-hint" className="text-muted text-sm">
        Ohne Angabe gelten die Grenzen dieser Instanz.
      </p>
      {LIMIT_FIELDS.map(([name, label]) => (
        <Field
          key={name}
          label={`${label} (höchstens ${most[name]})`}
          name={name}
          type="number"
          min={1}
          // One from the time when the instance allowed more may stay.
          max={Math.max(most[name], stored?.[name] ?? 0)}
          defaultValue={shown[name]![0]}
          aria-invalid={refusal?.invalid?.includes(name) || undefined}
          aria-describedby={
            refusal?.invalid?.includes(name)
              ? "token-error token-limits-hint"
              : "token-limits-hint"
          }
        />
      ))}
    </Disclosure>
  );
}
