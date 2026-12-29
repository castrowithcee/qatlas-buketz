"use client";

import {
  useId,
  useRef,
  useState,
  type AriaAttributes,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { CARRIER_CLASS, useCarrier } from "./carrier";
import { controlClass } from "./control-class";
import { DatePopover, outOfBounds, type DateRules } from "./date-popover";
import { Icon } from "./icons";
import { shownDate } from "./read-date";
import { useScript } from "./use-script";

export type DateInputProps = {
  /** The input that carries the value. Its `focus()` leads to what is seen. */
  ref?: Ref<HTMLInputElement>;
  id?: string;
  label: string;
  /** For a field whose name already stands beside it. */
  hideLabel?: boolean;
  name?: string;
  form?: string;
  value?: string;
  defaultValue?: string;
  disabled?: boolean;
  required?: boolean;
  /** Something that cannot be read empties it, as with a native input: see `isUnreadable`. */
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  /** The focus has left all of it. */
  onBlur?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
} & Pick<AriaAttributes, "aria-describedby" | "aria-invalid">;

/** The frame of a field with a carrier: its label above and what is wrong with it below. */
export function CarrierFrame({
  id,
  label,
  hideLabel,
  problem,
  onBlur,
  children,
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  problem: string | null;
  onBlur?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className="flex min-w-0 flex-col gap-1 text-sm"
      onBlur={
        onBlur &&
        (({ currentTarget: field, relatedTarget }: FocusEvent) => {
          const isWithin = [relatedTarget, document.activeElement].some((one) =>
            field.contains(one),
          );
          if (!isWithin) onBlur();
        })
      }
    >
      {!hideLabel && (
        <label id={`${id}-label`} htmlFor={id} className="break-words">
          {label}
        </label>
      )}
      <div className="relative flex min-w-0">{children}</div>
      {problem && (
        <span
          id={`${id}-problem`}
          role="alert"
          className="text-negative text-[0.8125rem]"
        >
          {problem}
        </span>
      )}
    </div>
  );
}

/** How a field of a frame is named and described. */
export const frameNames = (
  id: string,
  { label, hideLabel }: { label: string; hideLabel?: boolean },
  ...describedBy: (string | false | null | undefined)[]
) => ({
  ...(hideLabel
    ? { "aria-label": label }
    : { "aria-labelledby": `${id}-label` }),
  "aria-describedby": describedBy.filter(Boolean).join(" ") || undefined,
});

/**
 * A day, or with `withTime` a day with a time, that is picked in a calendar or typed. A native input carries the value,
 * YYYY-MM-DD or YYYY-MM-DDTHH:MM: it is what a form sends, resets and checks, and without a script it is the control.
 */
export function DateField({
  ref,
  id,
  label,
  hideLabel,
  name,
  form,
  value,
  defaultValue,
  disabled,
  withTime = false,
  isPast,
  required,
  min,
  max,
  period,
  onChange,
  onBlur,
  onKeyDown,
  "aria-describedby": describedBy,
  "aria-invalid": isInvalid,
}: DateInputProps &
  DateRules & {
    /** The other end of a period that the date belongs to, for the calendar to mark what lies between. */
    period?: () => { from?: string; to?: string };
  }) {
  const hasScript = useScript();
  const own = useId();
  const controlId = id ?? own;
  const carrier = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const field = useCarrier(carrier, {
    ...{ ref, shown: button, value, defaultValue, hasScript },
  });
  const { current, unread } = field;
  const [open, setOpen] = useState<{
    typed: string;
    period?: { from?: string; to?: string };
  } | null>(null);
  /** A press on the button of an open calendar closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);
  /** Enter brought about the click. */
  const isEnter = useRef(false);
  const rules = { withTime, isPast, required, min, max };
  const problem =
    unread?.problem ??
    (!field.isRefused
      ? null
      : current
        ? outOfBounds(current, rules)
        : required
          ? "Bitte ausfüllen"
          : null);

  const show = (typed: string) => setOpen({ typed, period: period?.() });
  function close(isLeft = false) {
    const active = document.activeElement;
    const popover = document.getElementById(`${controlId}-calendar`);
    const isLost =
      !active || active === document.body || popover?.contains(active);
    if (!isLeft && isLost) button.current!.focus();
    setOpen(null);
  }

  function onButtonKeyDown(event: KeyboardEvent<HTMLElement>) {
    const { key } = event;
    wasOpen.current = false;
    isEnter.current = key === "Enter";
    if (key === "Escape") field.takeBack();
    onKeyDown?.(event);
    const isTyped =
      key.length === 1 &&
      key !== " " &&
      !(event.ctrlKey || event.metaKey || event.altKey);
    if (!isTyped && key !== "ArrowDown" && key !== "ArrowUp") return;
    event.preventDefault();
    // A menu around it would go on to its next item.
    event.stopPropagation();
    show(isTyped ? key : (unread?.text ?? ""));
  }
  function onClick() {
    const { form } = button.current!;
    if (isEnter.current && form) {
      // As in every other input of a form.
      const submit = [...form.elements].find(
        (one) => (one as HTMLButtonElement).type === "submit",
      ) as HTMLElement | undefined;
      if (submit) submit.click();
      else form.requestSubmit();
    } else if (wasOpen.current) close();
    else show(unread?.text ?? "");
    wasOpen.current = isEnter.current = false;
  }

  const names = frameNames(
    controlId,
    { label, hideLabel },
    describedBy,
    problem && `${controlId}-problem`,
  );
  const shown = unread?.text ?? (current && shownDate(current));
  return (
    <CarrierFrame {...{ id: controlId, label, hideLabel, problem, onBlur }}>
      {hasScript && (
        <button
          ref={button}
          id={controlId}
          form={form}
          type="button"
          role="combobox"
          // Safari leaves out buttons otherwise, but not inputs.
          tabIndex={0}
          {...names}
          aria-haspopup="dialog"
          aria-expanded={open !== null}
          aria-controls={open ? `${controlId}-calendar` : undefined}
          aria-required={required}
          aria-invalid={isInvalid || problem !== null || undefined}
          disabled={disabled}
          onKeyDown={onButtonKeyDown}
          onKeyUp={() => {
            isEnter.current = false;
          }}
          onPointerDown={() => {
            wasOpen.current = open !== null;
            isEnter.current = false;
          }}
          onClick={onClick}
          className={`${controlClass} hover:border-muted aria-expanded:border-accent aria-expanded:ring-accent flex items-center gap-2 text-left disabled:opacity-60 aria-expanded:ring-1 pointer-coarse:text-base`}
        >
          <Icon name="calendar" className="text-muted size-4" />
          {shown ? (
            <span className="min-w-0 truncate">{shown}</span>
          ) : (
            <span aria-hidden="true" className="text-muted min-w-0 truncate">
              Datum wählen
            </span>
          )}
        </button>
      )}
      <input
        ref={carrier}
        // eslint-disable-next-line no-restricted-syntax -- here it only carries the value
        type={withTime ? "datetime-local" : "date"}
        name={name}
        form={form}
        value={value}
        defaultValue={defaultValue}
        required={required}
        disabled={disabled}
        min={min}
        max={max}
        onChange={onChange}
        {...(hasScript
          ? {
              "aria-hidden": true,
              tabIndex: -1,
              className: CARRIER_CLASS,
              onInvalid: field.onInvalid,
            }
          : {
              ...names,
              id: controlId,
              "aria-invalid": isInvalid,
              autoComplete: "off",
              className: controlClass,
            })}
      />
      {open && (
        <DatePopover
          id={`${controlId}-calendar`}
          label={label}
          value={current}
          typed={open.typed}
          period={open.period}
          rules={rules}
          anchor={() => button.current!.getBoundingClientRect()}
          onPut={field.put}
          onClose={close}
        />
      )}
    </CarrierFrame>
  );
}

type End = Omit<DateInputProps, "ref" | "onChange"> & DateRules;

/** The two ends of a period, each a field of its own with its name. One of them can be missing. */
export function DatePeriod({ from, to }: { from: End; to: End }) {
  const begin = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLInputElement>(null);
  return (
    <>
      <DateField
        ref={begin}
        {...from}
        period={() => ({ to: end.current!.value })}
      />
      <DateField
        ref={end}
        {...to}
        period={() => ({ from: begin.current!.value })}
      />
    </>
  );
}
