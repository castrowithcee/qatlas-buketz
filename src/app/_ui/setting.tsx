"use client";

import {
  useActionState,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { PlaceKind, TeamPlaceKind } from "@/lib/permissions";
import { normalizeLinks, PROJECT_LINKS_MAX } from "@/lib/projects/details";
import { Button } from "./button";
import { controlClass, quietTextClass, Select, SwitchMark } from "./choice";
import { ConfirmSheet } from "./confirm-sheet";
import { DateField } from "./date-field";
import { HiddenInputs } from "./field-admin";
import { NoScriptSubmit, Notice } from "./form";
import { Icon } from "./icons";
import { linksText, parseLinks } from "./link-text";
import type { PeopleChoice } from "./people-search";
import { pickedName } from "./picked-people";
import { saveSettingAction, type SettingName } from "./place-setting-actions";
import { flatList, propertyName } from "./property";
import { SaveBar, SaveMark } from "./save-state";
import { outcomeOf, projectKey, useSave } from "./use-save";

/** The place whose settings are shown, for every component here. */
type Place = { kind: TeamPlaceKind; id: string };
export type SettingPlace = {
  accountId: string;
  place: Place;
  version: number;
};
type One = SettingPlace & {
  setting: SettingName;
  /** As the text of its input, "" for none. */
  value: string;
};

/** The hidden inputs that name the place to its actions. */
export const placeInputs = ({
  kind,
  id,
}: {
  kind: PlaceKind;
  id: string;
}): Record<string, string> => ({
  [`${kind}Id`]: id,
});

/** One setting that is saved on its own. `hidden` and `bar` belong into the form of its input. */
function useSetting(
  { accountId, place, version, setting, value }: One,
  shown: (value: string) => ReactNode,
  trigger: RefObject<HTMLElement | null>,
) {
  // The browser takes this way before and without JavaScript.
  const [answer, action] = useActionState(saveSettingAction, null);
  const sent = { ...placeInputs(place), setting };
  const save = useSave<string>({
    key: `${projectKey(accountId, place.id)}setting:${setting}`,
    value,
    version,
    initial: outcomeOf(answer, value),
    send(next, base) {
      const form = new FormData();
      for (const [name, text] of Object.entries({ ...sent, value: next, base }))
        form.set(name, text);
      return saveSettingAction(null, form);
    },
  });
  return {
    ...save,
    action,
    store(next: string) {
      save.edit(next);
      save.save();
    },
    hidden: <HiddenInputs values={{ ...sent, base: save.base }} />,
    mark: (
      <SaveMark compact="always" state={save.sending ? "saving" : save.state} />
    ),
    bar: (
      <SaveBar
        save={save}
        trigger={trigger}
        current={save.current !== undefined && shown(save.current)}
        own={save.current !== undefined && shown(save.value)}
      />
    ),
  };
}

/** Name and value beside each other, and below each other where that is too narrow. */
export function SettingRow({
  label,
  labelFor,
  mark,
  children,
}: {
  label: string;
  /** The id of the input. */
  labelFor?: string;
  mark?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="@container text-sm">
      <div className="grid gap-1 @md:grid-cols-[8.75rem_minmax(0,1fr)] @md:gap-3">
        <div className="flex min-w-0 items-center gap-1 self-start @md:min-h-9">
          {labelFor ? (
            <label htmlFor={labelFor} className={propertyName}>
              {label}
            </label>
          ) : (
            <span className={propertyName}>{label}</span>
          )}
          {mark}
        </div>
        <div className="flex min-w-0 flex-col justify-center gap-1">
          {children}
        </div>
      </div>
    </div>
  );
}

const Hint = ({ id, children }: { id: string; children: ReactNode }) => (
  <p id={id} className="text-muted text-[0.8125rem]">
    {children}
  </p>
);

/** A text or date that is saved with Enter and on leaving it. Escape takes the input back. */
export function TextSetting({
  label,
  type = "text",
  lines = 1,
  required = false,
  maxLength,
  capitals = false,
  placeholder,
  preview,
  from,
  to,
  ...one
}: One & {
  label: string;
  type?: "text" | "date";
  /** The other end of the period that a date belongs to. */
  from?: string;
  to?: string;
  /** More than one: line breaks are part of the text. */
  lines?: number;
  required?: boolean;
  maxLength?: number;
  placeholder?: string;
  /** For a short code: entered in capitals. */
  capitals?: boolean;
  preview?: (value: string) => ReactNode;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const setting = useSetting(one, (value) => value || "Leer", input);
  /** Entered since the last time it was sent or left. */
  const [isTyping, setTyping] = useState(false);
  const [isInvalid, setInvalid] = useState(false);

  /** An empty input that needs a text goes back, one the browser cannot read stays. */
  function send() {
    const { validity } = input.current!;
    setInvalid(!validity.valid && !validity.valueMissing);
    if (validity.valueMissing) setting.discard();
    else if (validity.valid) setting.save();
    setTyping(false);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && !setting.sending) {
      setting.discard();
      setTyping(false);
      setInvalid(false);
    } else if (
      event.key === "Enter" &&
      lines > 1 &&
      (event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      send();
    }
  }
  const control = {
    id,
    ref: input,
    name: "value",
    value: setting.value,
    required,
    maxLength,
    placeholder,
    autoComplete: "off",
    "aria-invalid": isInvalid || undefined,
    className: capitals ? `${controlClass} max-w-30 uppercase` : controlClass,
    onKeyDown,
    onChange({ target }: { target: { value: string } }) {
      setTyping(true);
      setInvalid(false);
      setting.edit(capitals ? target.value.toUpperCase() : target.value);
    },
    // Against the value of somebody else the person decides with the buttons below.
    onBlur: () => isTyping && setting.current === undefined && send(),
  };
  return (
    <form
      action={setting.action}
      data-setting={one.setting}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      noValidate
    >
      {setting.hidden}
      <SettingRow label={label} labelFor={id} mark={setting.mark}>
        {type === "date" ? (
          <DateField
            {...control}
            label={label}
            hideLabel
            period={() => ({ from, to })}
          />
        ) : lines > 1 ? (
          <textarea rows={lines} {...control} className={quietTextClass} />
        ) : (
          <input {...control} />
        )}
        {isInvalid && (
          <Notice tone="error">
            Diese Eingabe ist unvollständig oder ungültig. Sie ist nicht
            gespeichert.
          </Notice>
        )}
        {/* Not while typing, except for what became of an input. */}
        {(!isTyping || setting.message) && !isInvalid && setting.bar}
        {preview && setting.value && (
          <details>
            <summary className="min-h-target text-muted flex w-fit cursor-pointer items-center text-[0.8125rem] underline">
              Vorschau
            </summary>
            {preview(setting.value)}
          </details>
        )}
        <NoScriptSubmit />
      </SettingRow>
    </form>
  );
}

/** A switch that is saved at once. Its values are "true" and "false". */
export function SwitchSetting({
  label,
  inverted = false,
  hint,
  ...one
}: One & {
  label: string;
  /** On stands for "false", for a setting that says what is left out. */
  inverted?: boolean;
  hint?: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const setting = useSetting(
    one,
    (value) => ((value === "true") !== inverted ? "An" : "Aus"),
    button,
  );
  const on = (setting.value === "true") !== inverted;
  const next = String(!(setting.value === "true"));
  return (
    <form
      action={setting.action}
      data-setting={one.setting}
      onSubmit={(event) => {
        event.preventDefault();
        setting.store(next);
      }}
    >
      {setting.hidden}
      <input type="hidden" name="value" value={next} />
      <SettingRow label={label} mark={setting.mark}>
        <button
          ref={button}
          type="submit"
          role="switch"
          aria-checked={on}
          aria-label={label}
          className="rounded-control pointer-coarse:min-h-target flex min-h-9 w-fit cursor-pointer items-center"
        >
          <SwitchMark on={on} />
        </button>
        {hint && <Hint id={`${one.setting}-hint`}>{hint}</Hint>}
        {setting.bar}
      </SettingRow>
    </form>
  );
}

/** A choice that is saved at once, or after a question about what follows from it. */
export function SelectSetting({
  label,
  hideLabel = false,
  options = [],
  people,
  empty,
  hint,
  question,
  ...one
}: One & {
  label: string;
  /** For a choice below a heading that already names it. */
  hideLabel?: boolean;
  options?: { id: string; name: string }[];
  /** People to choose from, as in `Select`. */
  people?: PeopleChoice;
  /** Names the choice of nothing. Missing: there is always a choice. */
  empty?: string;
  hint?: ReactNode;
  /** What the person has to confirm before another choice than the current one takes it away. */
  question?: {
    title: string;
    text: ReactNode;
    confirm: string;
    unless?: string;
  };
}) {
  const id = useId();
  const select = useRef<HTMLSelectElement>(null);
  const setting = useSetting(
    one,
    (value) =>
      [...options, ...(people?.known ?? [])].find(({ id }) => id === value)
        ?.name ?? (people && value ? pickedName(value) : empty),
    select,
  );
  const [asked, setAsked] = useState<string | null>(null);
  const content = (
    <>
      <Select
        id={id}
        ref={select}
        name="value"
        label={label}
        // Either the row or a heading shows it.
        hideLabel
        options={options}
        people={people}
        empty={empty}
        value={setting.value}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={({ target }) => {
          if (question && target.value !== question.unless) {
            setAsked(target.value);
          } else setting.store(target.value);
        }}
      />
      {hint && <Hint id={`${id}-hint`}>{hint}</Hint>}
      {setting.bar}
      <NoScriptSubmit />
    </>
  );
  return (
    <form
      action={setting.action}
      data-setting={one.setting}
      onSubmit={(event) => {
        event.preventDefault();
        setting.save();
      }}
    >
      {setting.hidden}
      {hideLabel ? (
        <div className="flex flex-col gap-1 text-sm">
          {content}
          {setting.mark}
        </div>
      ) : (
        <SettingRow label={label} labelFor={id} mark={setting.mark}>
          {content}
        </SettingRow>
      )}
      {question && asked !== null && (
        <ConfirmSheet
          title={question.title}
          confirm={question.confirm}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            setting.store(asked);
          }}
        >
          {question.text}
        </ConfirmSheet>
      )}
    </form>
  );
}

/** The links of a project: taken away and added one by one, each at once. */
export function LinksSetting(one: Omit<One, "setting">) {
  const box = useRef<HTMLUListElement>(null);
  const shown = (text: string) =>
    parseLinks(text)
      ?.map(({ label, url }) => `${label}: ${url}`)
      .join("\n") || "Keine";
  const setting = useSetting({ ...one, setting: "webLinks" }, shown, box);
  const [isWrong, setWrong] = useState(false);
  const links = parseLinks(setting.value) ?? [];

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const entered = new FormData(form);
    const next = normalizeLinks([
      ...links,
      {
        label: String(entered.get("linkLabel")),
        url: String(entered.get("linkUrl")),
      },
    ]);
    setWrong(!next);
    if (!next) return;
    setting.store(linksText(next));
    form.reset();
    form.querySelector<HTMLInputElement>("[name=linkLabel]")!.focus();
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      <ul ref={box} tabIndex={-1} aria-label="Links" className={flatList}>
        {links.map((link, index) => (
          <li key={index} className="flex min-h-14 items-center gap-3 py-1">
            <Icon name="link" className="text-muted" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-semibold wrap-anywhere">{link.label}</span>
              {/* What was refused stands here as well. */}
              {normalizeLinks([link]) ? (
                <a
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-muted text-[0.8125rem] wrap-anywhere underline"
                >
                  {link.url}
                </a>
              ) : (
                <span className="text-muted text-[0.8125rem] wrap-anywhere">
                  {link.url}
                </span>
              )}
            </span>
            <form
              action={setting.action}
              onSubmit={(event) => {
                event.preventDefault();
                box.current!.focus();
                setting.store(linksText(links.toSpliced(index, 1)));
              }}
            >
              {setting.hidden}
              <input
                type="hidden"
                name="value"
                value={linksText(links.toSpliced(index, 1))}
              />
              <Button
                type="submit"
                look="quiet"
                icon="close"
                label={`Link ${link.label} entfernen`}
              />
            </form>
          </li>
        ))}
      </ul>
      {links.length === 0 && <p className="text-muted">Noch keine Links.</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setting.save();
        }}
      >
        {setting.bar}
      </form>
      {links.length < PROJECT_LINKS_MAX && (
        <form
          action={setting.action}
          data-setting="webLinks"
          onSubmit={add}
          noValidate
          className="@container"
        >
          {setting.hidden}
          <input type="hidden" name="value" value={linksText(links)} />
          <div className="grid gap-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <input
              name="linkLabel"
              aria-label="Name des Links"
              placeholder="Name"
              autoComplete="off"
              aria-invalid={isWrong || undefined}
              className={controlClass}
            />
            <input
              name="linkUrl"
              type="url"
              aria-label="Adresse des Links"
              placeholder="https://"
              autoComplete="off"
              aria-invalid={isWrong || undefined}
              className={controlClass}
            />
            <Button type="submit">Hinzufügen</Button>
          </div>
          {isWrong && (
            <div className="pt-2">
              <Notice tone="error">
                Ein Link braucht einen Namen und eine Adresse mit http:// oder
                https://.
              </Notice>
            </div>
          )}
        </form>
      )}
      {setting.mark}
    </div>
  );
}
