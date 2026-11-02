"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth/client";
import { NEW_PASSWORD_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { Field, Notice, SubmitButton } from "../_ui/form";

export function ForgotPasswordForm() {
  const [state, setState] = useState<"idle" | "busy" | "sent" | "limited">(
    "idle",
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setState("busy");
    const { error } = await authClient.requestPasswordReset({
      email: String(form.get("email")),
      redirectTo: new URL(NEW_PASSWORD_PATH, window.location.origin).href,
    });
    setState(error?.status === 429 ? "limited" : "sent");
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
      {state === "limited" && (
        <Notice tone="error">
          Zu viele Anfragen. Bitte versuche es später erneut.
        </Notice>
      )}
      <SubmitButton busy={state === "busy"}>Link anfordern</SubmitButton>
      <Link href={SIGN_IN_PATH} className="text-sm underline">
        Zur Anmeldung
      </Link>
    </form>
  );
}
