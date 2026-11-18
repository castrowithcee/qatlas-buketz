"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton } from "../../_ui/form";
import { createTokenAction, revokeTokenAction } from "./actions";

export function CreateTokenForm() {
  const [state, action, pending] = useActionState(createTokenAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field
        label="Name (wofür das Token dient)"
        name="name"
        autoComplete="off"
        maxLength={60}
        required
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      {state?.token && (
        // Only here, in the response to the creating request: the server keeps no copy.
        <code
          data-testid="new-token"
          className="border-line block rounded-md border p-3 text-sm break-all select-all"
        >
          {state.token}
        </code>
      )}
      <SubmitButton busy={pending}>Token erzeugen</SubmitButton>
    </form>
  );
}

export function RevokeTokenForm({ tokenId }: { tokenId: string }) {
  const [state, action, pending] = useActionState(revokeTokenAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="tokenId" value={tokenId} />
      <button
        type="submit"
        disabled={pending}
        className="border-line rounded-md border px-3 py-1.5 text-sm disabled:opacity-60"
      >
        Widerrufen
      </button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
