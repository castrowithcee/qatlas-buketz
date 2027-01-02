"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

/** Where the text typed so far is held outside of the field. */
export type Draft = { read: () => string; write: (text: string) => void };

/**
 * Renames in place: render it instead of the name while renaming. Enter and leaving the field save,
 * Escape discards. An empty or unchanged name only closes.
 */
export function Rename({
  name,
  label = "Name",
  failed = "Speichern fehlgeschlagen.",
  maxLength,
  placeholder,
  draft,
  save,
  onClose,
}: {
  name: string;
  label?: string;
  /** Shown when `save` throws. */
  failed?: string;
  maxLength?: number;
  placeholder?: string;
  /** Keeps what is typed while the page renders the field anew elsewhere, such as in another group. */
  draft?: Draft;
  /** A returned text is the error to show; the field then stays open. */
  save: (name: string) => Promise<string | void>;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<Element | null>(null);
  const saving = useRef(false);
  const firstDraft = useRef(draft);
  const closed = useRef(false);
  const [error, setError] = useState<string>();
  const errorId = useId();

  useEffect(() => {
    before.current ??= document.activeElement;
    input.current!.focus();
    const typed = firstDraft.current?.read();
    if (typed) input.current!.value = typed;
    else input.current!.select();
  }, []);

  /** `keyboard`: the focus goes back, unless it has moved elsewhere meanwhile. */
  function close(keyboard: boolean) {
    closed.current = true;
    draft?.write("");
    const back =
      keyboard &&
      [input.current, document.body].includes(
        document.activeElement as HTMLElement,
      );
    onClose();
    if (back && before.current instanceof HTMLElement) before.current.focus();
  }

  async function commit(keyboard: boolean) {
    if (saving.current || closed.current) return;
    const value = input.current!.value.trim();
    if (!value || value === name) return close(keyboard);
    saving.current = true;
    setError(undefined);
    let message: string | void;
    try {
      message = await save(value);
    } catch {
      message = failed;
    }
    saving.current = false;
    if (closed.current) return;
    if (message) setError(message);
    else close(keyboard);
  }

  function onKeyDown(event: KeyboardEvent) {
    // The keys belong to the input method while it composes, and to nothing around the field.
    if (event.nativeEvent.isComposing) return event.stopPropagation();
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    // A surrounding sheet must stay open.
    event.stopPropagation();
    if (event.key === "Enter") void commit(true);
    else close(true);
  }

  return (
    <span className="flex w-full min-w-0 flex-col gap-1">
      <input
        ref={input}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        defaultValue={name}
        maxLength={maxLength}
        placeholder={placeholder}
        onInput={(event) => draft?.write(event.currentTarget.value)}
        onKeyDown={onKeyDown}
        onBlur={() => void commit(false)}
        className="border-accent bg-bg text-fg rounded-control min-h-target w-full min-w-0 border px-[0.4375rem]"
      />
      {error && (
        <span id={errorId} role="alert" className="text-negative text-sm">
          {error}
        </span>
      )}
    </span>
  );
}
