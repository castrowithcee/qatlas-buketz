"use client";

import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";

const LOOK =
  "text-[1.75rem] leading-[2.1875rem] font-bold tracking-tight wrap-anywhere text-balance md:text-4xl md:leading-[2.75rem]";

/**
 * The title over a text, the heading of the view. With `onChange` it is written in place; Enter and
 * arrow down call `onJump`, leaving it calls `onLeave`.
 */
export function TitleHeading({
  value,
  onChange,
  onFocus,
  onLeave,
  onJump,
  ref,
}: {
  value: string;
  onChange?: (text: string) => void;
  onFocus?: () => void;
  onLeave?: (text: string) => void;
  onJump?: (field: HTMLElement) => void;
  ref?: Ref<HTMLHeadingElement>;
}) {
  if (!onChange) return <h1 className={LOOK}>{value}</h1>;
  return (
    <Field
      ref={ref}
      value={value}
      onChange={onChange}
      onFocus={onFocus}
      onLeave={onLeave}
      onJump={onJump}
    />
  );
}

function Field({
  value,
  onChange,
  onFocus,
  onLeave,
  onJump,
  ref,
}: Parameters<typeof TitleHeading>[0]) {
  // React must not touch the text once somebody types in it.
  const [first] = useState(value);
  const field = useRef<HTMLHeadingElement>(null);
  useImperativeHandle(ref, () => field.current!, []);
  useLayoutEffect(() => {
    if (field.current!.textContent !== value)
      field.current!.textContent = value;
  }, [value]);
  return (
    <h1
      ref={field}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      tabIndex={0}
      spellCheck
      className={`${LOOK} rounded-control`}
      onInput={(event) => onChange!(event.currentTarget.textContent ?? "")}
      onFocus={onFocus}
      onBlur={(event) => onLeave?.(event.currentTarget.textContent ?? "")}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
        if (altKey || ctrlKey || metaKey) return;
        if (key !== "Enter" && (key !== "ArrowDown" || shiftKey)) return;
        event.preventDefault();
        onJump?.(event.currentTarget);
      }}
    >
      {first}
    </h1>
  );
}
