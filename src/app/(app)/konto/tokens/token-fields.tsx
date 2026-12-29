"use client";

import { Check, RadioRow } from "@/app/_ui/choice";
import { Field, Notice } from "@/app/_ui/form";
import { Disclosure } from "@/app/_ui/section";
import { Named } from "@/app/_ui/symbol";
import type { TokenLimits } from "@/lib/rate-limit/values";
import type { ScopeOption } from "@/lib/tokens";
import { TOKEN_NAME_MAX_LENGTH } from "@/lib/tokens/name";
import { LIMIT_FIELDS } from "./words";

const archivedText = ({ archived }: { archived: boolean }) =>
  archived ? " (archiviert)" : "";

/** By the names of the inputs. */
export type TokenValues = Record<string, string[]>;
export const EMPTY: TokenValues = Object.fromEntries(
  [
    "name",
    "readOnly",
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

/** Something in the restriction of a token that is not offered any more. name: of its input. */
export type Held = { name: string; id: string; label: string };

/** All that a person decides about a token, new or not. */
export function TokenFields({
  shown,
  workspaces,
  held = [],
  most,
  stored,
  refusal,
}: {
  shown: TokenValues;
  workspaces: ScopeOption[];
  held?: Held[];
  /** What the instance allows a token. */
  most: Record<keyof TokenLimits, number>;
  /** The present limits of the token. */
  stored?: TokenLimits;
  /** invalid: names of the limits the message is about, or "scope". */
  refusal: { message: string; invalid?: string[] } | null;
}) {
  const chosen = (name: string, value: string) => ({
    name,
    value,
    defaultChecked: shown[name]!.includes(value),
  });
  const isListed = workspaces.length > 0 || held.length > 0;
  const scopeRefused = refusal?.invalid?.includes("scope");
  const described = scopeRefused
    ? { "aria-invalid": true, "aria-describedby": "token-scope-error" }
    : {};
  return (
    <>
      <Field
        label="Wo läuft er?"
        name="name"
        defaultValue={shown.name![0]}
        placeholder="Zum Beispiel Laptop"
        autoComplete="off"
        maxLength={TOKEN_NAME_MAX_LENGTH}
        required
      />
      <fieldset className="flex min-w-0 flex-col">
        <legend className="text-sm">Umfang</legend>
        <Check {...chosen("readOnly", "1")}>Nur lesen</Check>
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
              Bereiche, erreicht das Token in deren Workspace nur diese. Zu
              einem ganzen Workspace gehört auch dein persönlicher Bereich
              darin.
            </p>
            {workspaces.map((workspace) => (
              <div key={workspace.id} className="flex flex-col">
                <Check {...chosen("workspace", workspace.id)}>
                  <Named
                    kind="workspace"
                    id={workspace.id}
                    name={`Workspace ${workspace.name}`}
                  />
                </Check>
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
                        <Check key={base.id} {...chosen("base", base.id)}>
                          <Named
                            kind="base"
                            id={base.id}
                            name={`Base ${base.name}${archivedText(base)}`}
                          />
                        </Check>
                      ))}
                    {workspace.personal.map((area) => (
                      <Check key={area.id} {...chosen("personal", area.id)}>
                        {area.name}
                      </Check>
                    ))}
                    {workspace.projects
                      .filter((project) => project.personal)
                      .map((project) => (
                        <Check
                          key={project.id}
                          {...chosen("project", project.id)}
                        >
                          Persönliches Projekt {project.name}
                          {project.archived && " (archiviert)"}
                        </Check>
                      ))}
                    {workspace.bases
                      .filter((base) => base.personal)
                      .map((base) => (
                        <Check key={base.id} {...chosen("base", base.id)}>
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
      <LimitFields {...{ shown, most, stored, refusal }} />
      {refusal && !scopeRefused && (
        <div id="token-error">
          <Notice tone="error">{refusal.message}</Notice>
        </div>
      )}
    </>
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
