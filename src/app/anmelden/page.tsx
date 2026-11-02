import type { Metadata } from "next";
import { Shell } from "../_ui/form";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Anmelden – Buketz" };

export default function SignInPage() {
  return (
    <Shell title="Anmelden">
      <SignInForm />
    </Shell>
  );
}
