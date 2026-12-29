"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { PlaceKind } from "@/lib/permissions";
import { takesPermissions } from "@/lib/permissions/catalog";
import { AccessLabel } from "./access-label";
import { Button } from "./button";
import { controlClass, Select } from "./choice";
import { ConfirmSheet } from "./confirm-sheet";
import { useDraft } from "./draft";
import { HiddenInputs } from "./field-admin";
import { NoScriptSubmit, Notice } from "./form";
import {
  addAccessAction,
  removeAccessAction,
  saveRoleAction,
  type AddAccessState,
} from "./place-access-actions";
import { PeopleButton } from "./people-button";
import { groupOptions } from "./people-search";
import type { AccessEntry } from "./place-access-text";
import { flatList } from "./property";
import { SaveBar, SaveMark } from "./save-state";
import { placeInputs } from "./setting";
import { outcomeOf, projectKey, useSave } from "./use-save";

type Place = { kind: PlaceKind; id: string };

/** Adds a person or group: first it says who gets access, then with a role. */
export function AddAccess({
  place,
  groups,
  peopleOnly = false,
}: {
  place: Place;
  /** Those that can still be added. */
  groups: { id: string; name: string }[];
  /** A project or base in a personal area takes no groups. */
  peopleOnly?: boolean;
}) {
  const [state, action, pending] = useActionState(addAccessAction, null);
  const id = useId();
  const isPersonal = place.kind === "personal" || peopleOnly;
  const label = isPersonal
    ? "Person hinzufügen"
    : "Person oder Gruppe hinzufügen";
  const candidate = state?.candidate;
  const notice = useRef<HTMLDivElement>(null);
  // What was confirmed is gone with its button.
  useEffect(() => {
    if (state?.notice?.tone === "info") notice.current!.focus();
  }, [state]);
  function choose(who: string) {
    const form = new FormData();
    const sent = { ...placeInputs(place), who };
    for (const [name, text] of Object.entries(sent)) form.set(name, text);
    startTransition(() => action(form));
  }
  return (
    <div className="flex flex-col gap-2.5 text-sm">
      <PeopleButton
        people={{
          scope: { kind: "place_access", placeId: place.id },
          besides: groupOptions(groups),
          address: "E-Mail-Adresse",
        }}
        isBusy={pending}
        onPick={choose}
      >
        {label}
      </PeopleButton>
      <form action={action} className="hidden flex-wrap gap-2 noscript:flex">
        <HiddenInputs values={placeInputs(place)} />
        <input
          name="who"
          aria-label={label}
          aria-describedby={`${id}-hint`}
          placeholder={
            isPersonal ? "E-Mail-Adresse" : "E-Mail-Adresse oder Gruppe"
          }
          defaultValue={state?.entered}
          autoComplete="off"
          autoCapitalize="none"
          required
          className={`${controlClass} flex-1 basis-48`}
        />
        <Button type="submit">Hinzufügen</Button>
      </form>
      <p
        id={`${id}-hint`}
        className="text-muted text-[0.8125rem] leading-[1.125rem]"
      >
        Suche nach dem Namen, der Gruppe oder der ganzen E-Mail-Adresse. Bevor
        jemand Zugriff erhält, siehst du, wer dazukommt.
      </p>
      {candidate && (
        <ConfirmAccess
          key={candidate.id}
          place={place}
          candidate={candidate}
          answer={state}
          action={action}
          pending={pending}
        />
      )}
      <div ref={notice} tabIndex={-1} className="empty:hidden">
        {state?.notice && (
          <Notice tone={state.notice.tone}>{state.notice.message}</Notice>
        )}
      </div>
    </div>
  );
}

/** Step two of adding: who gets access, and with which role. */
function ConfirmAccess({
  place,
  candidate,
  answer,
  action,
  pending,
}: {
  place: Place;
  candidate: NonNullable<NonNullable<AddAccessState>["candidate"]>;
  answer: AddAccessState;
  action: (form: FormData) => void;
  pending: boolean;
}) {
  // After a refusal the candidate comes back with the role that was chosen.
  const { shown, form } = useDraft(candidate.roleId, {
    answer,
    fields: (next) => ({ roleId: [next] }),
  });
  return (
    <form
      {...form}
      action={action}
      className="border-line rounded-box flex flex-col gap-3 border p-3"
    >
      <HiddenInputs
        values={{
          ...placeInputs(place),
          [`${candidate.kind}Id`]: candidate.id,
        }}
      />
      <Notice>{candidate.message}</Notice>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <Select
            label="Rolle"
            name="roleId"
            options={candidate.roles}
            defaultValue={shown}
          />
        </div>
        <Button type="submit" look="primary" disabled={pending}>
          Zugriff bestätigen
        </Button>
      </div>
    </form>
  );
}

/** Gives an agent of the workspace a role here. It has no address, so it is picked from a list. */
export function AddAgent({
  place,
  agents,
  roles,
}: {
  place: Place;
  /** Those without a role here yet. */
  agents: { accountId: string; name: string }[];
  roles: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(addAccessAction, null);
  return (
    <div className="flex flex-col gap-2.5 text-sm">
      {agents.length > 0 && (
        <form action={action} className="flex flex-wrap items-end gap-2">
          <HiddenInputs values={{ ...placeInputs(place), agent: "1" }} />
          <div className="min-w-0 flex-1 basis-40">
            <Select
              label="Agent des Workspace"
              name="userId"
              options={agents.map(({ accountId, name }) => ({
                id: accountId,
                name,
              }))}
              defaultValue={agents[0]!.accountId}
            />
          </div>
          <div className="min-w-0 flex-1 basis-40">
            <Select
              label="Rolle des Agent"
              name="roleId"
              options={roles}
              defaultValue={roles[0]?.id}
            />
          </div>
          <Button type="submit" disabled={pending}>
            Agent hinzufügen
          </Button>
        </form>
      )}
      {state?.notice && (
        <Notice tone={state.notice.tone}>{state.notice.message}</Notice>
      )}
    </div>
  );
}

type Shared = {
  accountId: string;
  place: Place;
  /** When the entries were read, in milliseconds. */
  readAt: number;
};

export function AccessList({
  entries,
  canManage,
  ...shared
}: Shared & { entries: AccessEntry[]; canManage: boolean }) {
  // Above the rows, which go away with what was removed.
  const [answer, remove, pending] = useActionState(removeAccessAction, null);
  const [asked, setAsked] = useState<{
    entry: AccessEntry;
    form: FormData;
  } | null>(null);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (answer) notice.current!.focus();
  }, [answer]);
  return (
    <>
      <div ref={notice} tabIndex={-1} className="empty:hidden">
        {answer && <Notice tone={answer.tone}>{answer.message}</Notice>}
      </div>
      <ul aria-label="Zugriff" className={flatList}>
        {entries.map((entry) => (
          <li
            key={`${entry.kind}:${entry.id}`}
            className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
          >
            <AccessLabel {...entry} />
            {canManage && entry.roleId !== null ? (
              <>
                <RoleForm {...shared} entry={entry} roleId={entry.roleId} />
                <form
                  action={remove}
                  onSubmit={(event: FormEvent<HTMLFormElement>) => {
                    event.preventDefault();
                    setAsked({
                      entry,
                      form: new FormData(event.currentTarget),
                    });
                  }}
                >
                  <HiddenInputs
                    values={{
                      ...holder(shared.place, entry),
                      ...(entry.version !== undefined && {
                        version: String(entry.version),
                      }),
                    }}
                  />
                  <Button
                    type="submit"
                    look="quiet"
                    icon="close"
                    label={`${entry.name} den Zugriff entziehen`}
                    disabled={pending}
                  />
                </form>
              </>
            ) : (
              <span className="text-muted">{entry.roleName}</span>
            )}
          </li>
        ))}
      </ul>
      {asked && (
        <ConfirmSheet
          title="Zugriff entziehen"
          confirm="Zugriff entziehen"
          onClose={() => setAsked(null)}
          onConfirm={() => {
            startTransition(() => remove(asked.form));
            setAsked(null);
          }}
        >
          {asked.entry.removing}
        </ConfirmSheet>
      )}
    </>
  );
}

const holder = (place: Place, { kind, id }: AccessEntry) => ({
  ...placeInputs(place),
  [`${kind}Id`]: id,
});

/** The role of its own, saved at once. A weaker one takes access away and asks before. */
function RoleForm({
  accountId,
  place,
  readAt,
  entry,
  roleId,
}: Shared & { entry: AccessEntry; roleId: string }) {
  const [answer, action] = useActionState(saveRoleAction, null);
  const select = useRef<HTMLSelectElement>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const hidden = holder(place, entry);
  const save = useSave<string>({
    key: `${projectKey(accountId, place.id)}role:${entry.id}`,
    value: roleId,
    version: readAt,
    initial: outcomeOf(answer, roleId),
    send(next, base) {
      const form = new FormData();
      const sent = { ...hidden, roleId: next, base };
      for (const [name, text] of Object.entries(sent)) form.set(name, text);
      return saveRoleAction(null, form);
    },
  });
  const nameOf = (id: string) => entry.roles.find((r) => r.id === id)?.name;
  function store(next: string) {
    save.edit(next);
    save.save();
  }
  const bar = (
    <SaveBar
      save={save}
      trigger={select}
      current={save.current !== undefined && nameOf(save.current)}
      own={save.current !== undefined && nameOf(save.value)}
    />
  );
  return (
    <form
      action={action}
      onSubmit={(event) => {
        event.preventDefault();
        save.save();
      }}
      // What became of a change takes the whole line below.
      className="contents"
    >
      <HiddenInputs values={{ ...hidden, base: save.base }} />
      <span className="flex items-center gap-1">
        <SaveMark
          compact="always"
          state={save.sending ? "saving" : save.state}
        />
        <span className="w-[9.25rem] max-md:w-[7.75rem]">
          <Select
            ref={select}
            name="roleId"
            label={`Rolle von ${entry.name}`}
            hideLabel
            options={entry.roles}
            value={save.value}
            onChange={({ target }) => {
              const [before, next] = [save.confirmed, target.value].map((id) =>
                entry.roles.find((r) => r.id === id),
              );
              if (takesPermissions(before, next)) setAsked(target.value);
              else store(target.value);
            }}
          />
        </span>
        <NoScriptSubmit />
      </span>
      {(save.message || save.unsent) && (
        <div className="order-last w-full">{bar}</div>
      )}
      {asked !== null && (
        <ConfirmSheet
          title="Rolle ändern"
          confirm="Rolle ändern"
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            store(asked);
          }}
        >
          „{nameOf(asked)}“ statt „{nameOf(save.confirmed)}“: {entry.lowering}
        </ConfirmSheet>
      )}
    </form>
  );
}
