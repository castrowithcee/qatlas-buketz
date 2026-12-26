import type { Metadata } from "next";
import { EmptyState } from "@/app/_ui/empty-state";
import { SignInLink } from "./sign-in-link";

const title = "Diese Seite ist nicht verfügbar";
export const metadata: Metadata = { title };

/** The same for a page that never was and one that is not for everybody. */
export default function NoPublicPage() {
  return (
    <>
      <h1 className="sr-only">Nicht gefunden</h1>
      <EmptyState title={title} action={<SignInLink />}>
        Es gibt sie nicht, oder sie ist nicht öffentlich. Mit einem Zugang zur
        App siehst du nach der Anmeldung mehr.
      </EmptyState>
    </>
  );
}
