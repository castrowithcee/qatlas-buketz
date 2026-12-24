"use client";

import {
  startTransition,
  useActionState,
  useState,
  type FormEvent,
} from "react";

/** Sent by hand: React resets a form after its action, what was chosen included. */
export function useSent<S>(
  action: (previous: S | null, form: FormData) => Promise<S | null>,
) {
  const [state, send, pending] = useActionState<S | null, FormData>(
    action,
    null,
  );
  return {
    pending,
    action: send,
    onSubmit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const { submitter } = event.nativeEvent as SubmitEvent;
      const data = new FormData(event.currentTarget, submitter);
      startTransition(() => send(data));
    },
    state,
  };
}

/** What of a preview is chosen to be overwritten, kept while paging and filtering. */
export function useOverwriteChoice<K>(version: number) {
  const [choice, setChoice] = useState({
    version,
    keys: new Set<K>(),
    all: false,
    dropped: false,
  });
  // Another version is another preview: what was chosen before means nothing there.
  if (choice.version !== version) {
    setChoice({
      version,
      keys: new Set(),
      all: false,
      dropped: choice.all || choice.keys.size > 0,
    });
  }
  return {
    ...choice,
    toggle: (key: K, checked: boolean) =>
      setChoice((current) => {
        const keys = new Set(current.keys);
        if (checked) keys.add(key);
        else keys.delete(key);
        return { ...current, keys, dropped: false };
      }),
    setAll: (all: boolean) =>
      setChoice((current) => ({ ...current, all, dropped: false })),
  };
}
