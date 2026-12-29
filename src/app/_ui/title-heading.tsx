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
 * arrow down call `onJump`, leaving it calls `onLeave`. A field with the value `blank` is empty and
 * shows it muted, as a placeholder.
 */
export function TitleHeading({
  value,
  blank,
  onChange,
  onFocus,
  onLeave,
  onJump,
  ref,
}: {
  value: string;
  blank?: string;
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
      blank={blank}
      onChange={onChange}
      onFocus={onFocus}
      onLeave={onLeave}
      onJump={onJump}
    />
  );
}

function Field({
  value,
  blank,
  onChange,
  onFocus,
  onLeave,
  onJump,
  ref,
}: Parameters<typeof TitleHeading>[0]) {
  // React must not touch the text once somebody types in it.
  const [first] = useState(value === blank ? "" : value);
  const field = useRef<HTMLHeadingElement>(null);
  useImperativeHandle(ref, () => field.current!, []);
  useLayoutEffect(() => {
    const text = field.current!.textContent;
    // Somebody may type the very words of the placeholder.
    if (text !== value)
      field.current!.textContent = value === blank ? "" : value;
  }, [value, blank]);
  return (
    <h1
      ref={field}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      tabIndex={0}
      spellCheck
      className={`${LOOK} rounded-control empty:before:text-muted empty:before:content-[attr(data-ph)]`}
      data-ph={blank}
      // Without text the heading would have no name.
      aria-label={blank && (value === blank || !value) ? blank : undefined}
      onInput={(event) => {
        // A browser may leave a line break behind, which hides the placeholder.
        if (!event.currentTarget.textContent)
          event.currentTarget.replaceChildren();
        onChange!(event.currentTarget.textContent ?? "");
      }}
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
