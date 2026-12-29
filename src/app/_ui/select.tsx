"use client";

import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type Ref,
  type SelectHTMLAttributes,
} from "react";
import { controlClass } from "./control-class";
import { Icon } from "./icons";
import { nextOption, OptionLook, SEARCH_FROM, type Option } from "./option";
import { OptionPopover } from "./option-popover";
import { useScript } from "./use-script";

/**
 * Single choice from a list that the app draws itself. A native select carries the value: it is what a form sends,
 * resets and checks, it brings about `onChange`, and without a script it is the control. `empty` is the label of the
 * option that stands for no value.
 */
export function Select({
  ref,
  id,
  label,
  options,
  empty,
  hideLabel,
  name,
  form,
  value,
  defaultValue,
  required,
  disabled,
  onChange,
  "aria-describedby": describedBy,
  "aria-invalid": isInvalid,
  ...trigger
}: {
  /** The select that carries the value. Its `focus()` leads to what is seen. */
  ref?: Ref<HTMLSelectElement>;
  label: string;
  options: readonly Option[];
  empty?: string;
  /** For a select in a row whose context already says what it chooses. */
  hideLabel?: boolean;
} & Pick<
  SelectHTMLAttributes<HTMLSelectElement>,
  | "id"
  | "name"
  | "form"
  | "value"
  | "defaultValue"
  | "required"
  | "disabled"
  | "onChange"
  | "aria-busy"
  | "aria-describedby"
  | "aria-invalid"
> & { "data-autofocus"?: boolean | "" }) {
  const hasScript = useScript();
  const own = useId();
  const controlId = id ?? own;
  const carrier = useRef<HTMLSelectElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** What the search starts with. Null: closed. */
  const [open, setOpen] = useState<string | null>(null);
  const [isRefused, setRefused] = useState(false);
  /** A press on the button of an open list closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);
  /** What was typed on the closed control in one go. */
  const typed = useRef({ text: "", until: 0 });
  const entries =
    empty === undefined ? options : [{ id: "", name: empty }, ...options];
  const entryOf = (value: unknown) =>
    entries.find(({ id }) => id === String(value));

  // A form that is reset or filled by a script changes the select without telling React.
  const drawn = useSyncExternalStore(
    useCallback((onChange) => {
      const later = () => queueMicrotask(onChange);
      const select = carrier.current;
      select?.addEventListener("change", onChange);
      document.addEventListener("reset", later);
      return () => {
        select?.removeEventListener("change", onChange);
        document.removeEventListener("reset", later);
      };
    }, []),
    () => carrier.current?.value,
    () => undefined,
  );
  const chosen =
    (value !== undefined && entryOf(value)) ||
    entryOf(drawn ?? defaultValue) ||
    (drawn === undefined && entries.find(({ disabled }) => !disabled)) ||
    undefined;
  const isMissing = isRefused && !chosen?.id;

  useImperativeHandle(ref, () => carrier.current!, []);
  useEffect(() => {
    if (!hasScript) return;
    const select = carrier.current!;
    // An iPhone would open its own list on a select that has the focus, even if only for a moment.
    select.focus = (options) => button.current?.focus(options);
    return () => void Reflect.deleteProperty(select, "focus");
  }, [hasScript]);

  function close() {
    const active = document.activeElement;
    const popover = document.getElementById(`${controlId}-list`);
    if (!active || active === document.body || popover?.contains(active)) {
      button.current!.focus();
    }
    setOpen(null);
  }

  function pick(id: string) {
    const select = carrier.current!;
    if (select.value === id) return;
    select.value = id;
    for (const type of ["input", "change"]) {
      select.dispatchEvent(new Event(type, { bubbles: true }));
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    const { key } = event;
    wasOpen.current = false;
    const isTyping = event.timeStamp < typed.current.until;
    if (key === "ArrowDown" || key === "ArrowUp") setOpen("");
    else if (
      key.length !== 1 ||
      (key === " " && !isTyping) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return;
    } else if (entries.length >= SEARCH_FROM) setOpen(key);
    else {
      typed.current = {
        text: isTyping ? typed.current.text + key : key,
        until: event.timeStamp + 1000,
      };
      const next = nextOption(entries, typed.current.text, chosen?.id ?? "");
      if (next) pick(next.id);
    }
    event.preventDefault();
  }

  const described =
    [describedBy, isMissing && `${controlId}-missing`]
      .filter(Boolean)
      .join(" ") || undefined;
  const named = hideLabel
    ? { "aria-label": label }
    : { "aria-labelledby": `${controlId}-label` };
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      {!hideLabel && (
        <label
          id={`${controlId}-label`}
          htmlFor={controlId}
          className="break-words"
        >
          {label}
        </label>
      )}
      <div className="relative flex min-w-0">
        {hasScript && (
          <button
            ref={button}
            {...trigger}
            id={controlId}
            type="button"
            role="combobox"
            // Safari leaves out buttons otherwise, but not selects.
            tabIndex={0}
            {...named}
            aria-describedby={described}
            aria-haspopup="listbox"
            aria-expanded={open !== null}
            aria-controls={open === null ? undefined : `${controlId}-list`}
            aria-required={required}
            aria-invalid={isInvalid || isMissing || undefined}
            disabled={disabled}
            onKeyDown={onKeyDown}
            onPointerDown={() => {
              wasOpen.current = open !== null;
            }}
            onClick={() => {
              if (wasOpen.current) close();
              else setOpen("");
              wasOpen.current = false;
            }}
            className={`${controlClass} hover:border-muted aria-expanded:border-accent aria-expanded:ring-accent flex items-center gap-2 text-left disabled:opacity-60 aria-expanded:ring-1 pointer-coarse:text-base`}
          >
            {chosen ? <OptionLook option={chosen} isLine /> : null}
            <Icon name="chevron" className="text-muted ml-auto size-3" />
          </button>
        )}
        {/* eslint-disable-next-line no-restricted-syntax -- here it only carries the value */}
        <select
          ref={carrier}
          name={name}
          form={form}
          value={value}
          defaultValue={defaultValue}
          required={required}
          disabled={disabled}
          onChange={onChange}
          {...(hasScript
            ? {
                "aria-hidden": true,
                tabIndex: -1,
                className:
                  "pointer-events-none absolute inset-0 size-full min-h-0 min-w-0 opacity-0",
                onInvalid: (event) => {
                  event.preventDefault();
                  setRefused(true);
                  const select = event.currentTarget;
                  const fields = [...(select.form?.elements ?? [])];
                  const first = fields.find(
                    (field) =>
                      (field as HTMLInputElement).validity?.valid === false,
                  );
                  // The browser goes to the first one that it reports itself, after this event.
                  if (first === select) setTimeout(() => select.focus());
                },
              }
            : {
                ...trigger,
                ...named,
                id: controlId,
                "aria-describedby": describedBy,
                "aria-invalid": isInvalid,
                className: controlClass,
              })}
        >
          {entries.map(({ id, name, detail, disabled }) => (
            <option key={id} value={id} disabled={disabled}>
              {detail ? `${name}, ${detail}` : name}
            </option>
          ))}
        </select>
      </div>
      {isMissing && (
        <span
          id={`${controlId}-missing`}
          role="alert"
          className="text-negative text-[0.8125rem]"
        >
          Bitte ausfüllen
        </span>
      )}
      {open !== null && (
        <OptionPopover
          id={`${controlId}-list`}
          label={label}
          options={entries}
          chosen={chosen ? [chosen.id] : []}
          typed={open}
          anchor={() => button.current!.getBoundingClientRect()}
          onPick={pick}
          onClose={close}
        />
      )}
    </div>
  );
}
