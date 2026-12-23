import Link from "next/link";
import { buttonClass } from "./button";

export const notFoundTitle = "Nicht gefunden";

/** Does not tell what does not exist from what the account may not see. */
export function NotFoundText() {
  return (
    <>
      <p>
        Diese Adresse gibt es nicht, oder du hast keinen Zugriff auf ihren
        Inhalt.
      </p>
      <Link href="/" className={`${buttonClass()} self-start`}>
        Zur Startseite
      </Link>
    </>
  );
}
