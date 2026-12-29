"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CARRIER_CLASS, useCarrier } from "./carrier";
import { controlClass } from "./control-class";
import { CarrierFrame, frameNames, type DateInputProps } from "./date-field";
import { readTime } from "./read-date";
import { useScript } from "./use-script";

/**
 * A time that is typed, such as "17:30", "1730" or "9". It counts with Enter and once the focus leaves. A native input
 * carries the value HH:MM, see `DateField`.
 */
export function TimeField({
  ref,
  id,
  label,
  hideLabel,
  placeholder = "17:30",
  name,
  form,
  value,
  defaultValue,
  required,
  disabled,
  onChange,
  onBlur,
  onKeyDown,
  "aria-describedby": describedBy,
  "aria-invalid": isInvalid,
}: DateInputProps & { placeholder?: string }) {
  const hasScript = useScript();
  const own = useId();
  const controlId = id ?? own;
  const carrier = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const field = useCarrier(carrier, {
    ...{ ref, shown: input, value, defaultValue, hasScript },
  });
  const { current, unread } = field;
  /** Null: nothing was typed since the value was put. */
  const [text, setText] = useState<string | null>(null);
  const problem =
    unread?.problem ??
    (field.isRefused && required && !current ? "Bitte ausfüllen" : null);

  // Before React gets the event, so that what is around it, such as a form that saves when it is left, knows the value.
  const settle = useEffectEvent((event: Event) => {
    const isEnd =
      event.type === "focusout"
        ? document.activeElement !== input.current
        : (event as KeyboardEvent).key === "Enter";
    // Without the input it is taken away with the focus in it.
    if (!isEnd || !input.current || text === null) return;
    const time = text.trim() && readTime(text);
    flushSync(() => {
      setText(null);
      if (time !== null) field.put(time);
      else {
        const problem = "Das ist keine Uhrzeit. Schreibe zum Beispiel 17:30.";
        field.put("", { text, problem });
      }
    });
  });
  useEffect(() => {
    const element = input.current;
    if (!hasScript || !element) return;
    const listener = (event: Event) => settle(event);
    for (const type of ["keydown", "focusout"]) {
      element.addEventListener(type, listener);
    }
    return () => {
      for (const type of ["keydown", "focusout"]) {
        element.removeEventListener(type, listener);
      }
    };
  }, [hasScript]);

  const names = frameNames(
    controlId,
    { label, hideLabel },
    describedBy,
    problem && `${controlId}-problem`,
  );
  return (
    <CarrierFrame {...{ id: controlId, label, hideLabel, problem, onBlur }}>
      {hasScript && (
        <input
          ref={input}
          id={controlId}
          form={form}
          type="text"
          // With digits first, and a sign that parts them.
          inputMode="decimal"
          autoComplete="off"
          placeholder={placeholder}
          {...names}
          aria-required={required}
          aria-invalid={isInvalid || problem !== null || undefined}
          disabled={disabled}
          value={text ?? unread?.text ?? current}
          // Only its value is one for the form.
          onInput={(event) => event.stopPropagation()}
          onChange={(event) => {
            event.stopPropagation();
            setText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              flushSync(() => setText(null));
              field.takeBack();
            }
            onKeyDown?.(event);
          }}
          className={controlClass}
        />
      )}
      <input
        ref={carrier}
        // eslint-disable-next-line no-restricted-syntax -- here it only carries the value
        type="time"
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
    </CarrierFrame>
  );
}
