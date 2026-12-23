"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth/client";
import { NEW_PASSWORD_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { waitOf } from "@/lib/rate-limit/wait";
import { Field, Notice, SubmitButton } from "../_ui/form";

export function ForgotPasswordForm() {
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [wait, setWait] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setState("busy");
    setWait(undefined);
    const { error } = await authClient.requestPasswordReset({
      email: String(form.get("email")),
      redirectTo: new URL(NEW_PASSWORD_PATH, window.location.origin).href,
    });
    if (error?.status === 429) {
      setState("idle");
      return setWait(waitOf(error));
    }
    setState("sent");
  }

  if (state === "sent") {
    return (
      <div className="flex flex-col gap-4">
        <Notice>
          Wenn es zu dieser Adresse ein Konto gibt, kommt gleich eine Mail mit
          einem Link. Er gilt eine Stunde.
        </Notice>
        <Link href={SIGN_IN_PATH} className="text-sm underline">
          Zur Anmeldung
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field
        label="E-Mail"
        name="email"
        type="email"
        autoComplete="username"
        required
      />
      {wait && (
        <Notice tone="error">
          Zu viele Anfragen. Bitte warte {wait} und versuche es dann erneut.
        </Notice>
      )}
      <SubmitButton busy={state === "busy"}>Link anfordern</SubmitButton>
      <Link href={SIGN_IN_PATH} className="text-sm underline">
        Zur Anmeldung
      </Link>
    </form>
  );
}
