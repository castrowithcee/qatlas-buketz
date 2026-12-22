"use client";

import {
  startTransition,
  useActionState,
  useState,
  type FormEvent,
} from "react";

export const NO_ANSWER =
  "Keine Antwort vom Server. Prüfe die Verbindung und versuche es erneut.";

/**
 * A server action for forms that keeps what was entered when no answer comes. Without JavaScript
 * the form is sent as it is.
 */
export function useSend<Answer>(
  send: (previous: Answer | null, form: FormData) => Promise<Answer>,
  unanswered: (form: FormData) => Answer,
) {
  const [posted, action] = useActionState(send, null);
  const [answered, setAnswered] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  return {
    answer: answered ?? posted,
    busy,
    reset: () => setAnswered(null),
    form: {
      action,
      onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        // Tells the action that this page can navigate by itself.
        form.set("scripted", "1");
        setBusy(true);
        setAnswered(null);
        startTransition(async () => {
          const next = await send(null, form).catch(() => unanswered(form));
          setAnswered(next);
          setBusy(false);
        });
      },
    },
  };
}

export function Hidden({ fields }: { fields: Record<string, string> }) {
  return Object.entries(fields).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}
