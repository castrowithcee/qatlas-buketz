/** What the page of a guest asks of its routes. Nothing here knows the rest of the app. */

import {
  guestImagesPath,
  guestJoinPath,
  guestSessionPath,
} from "@/lib/auth/routes";
import { GUEST_LIMITS, GUEST_NAME_MAX_LENGTH } from "@/lib/boards/guest-rules";
import type { GuestState } from "./guest";

export type GuestAnswer<T> =
  | { status: "ok"; value: T }
  /** The link or the session is over, or never was. */
  | { status: "ended" }
  | { status: "refused"; message: string };

const NO_ANSWER =
  "Es kam keine Antwort. Prüfe die Verbindung und versuche es noch einmal.";
export const TOO_LONG = `Der Name ist zu lang. Möglich sind höchstens ${GUEST_NAME_MAX_LENGTH} Zeichen.`;
export const NO_NAME = "Gib einen Namen ein, den die anderen lesen können.";
const IMAGE_TOO_LARGE = `Das Bild ist zu groß. Möglich sind höchstens ${GUEST_LIMITS.imageBytes / 1_000_000} MB.`;

const MESSAGES: Record<string, string> = {
  invalid_name: NO_NAME,
  busy: "Gerade kommen sehr viele Gäste dazu. Versuche es in ein paar Minuten noch einmal.",
  view_only: "Du darfst dieses Board nur ansehen.",
  too_many_images: `Mehr Bilder gehen nicht. Jeder Gast kann höchstens ${GUEST_LIMITS.images} hochladen.`,
  images_not_accepted: "Gerade werden keine Bilder angenommen.",
  image_too_large: IMAGE_TOO_LARGE,
  unsupported_image:
    "Auf ein Board kommen nur Bilder als PNG, JPEG, GIF oder WebP.",
};

const waitText = (seconds: number) =>
  seconds > 90 ? `in ${Math.ceil(seconds / 60)} Minuten` : "in einer Minute";

async function ask<T>(
  path: string,
  init?: RequestInit,
): Promise<GuestAnswer<T>> {
  try {
    const response = await fetch(path, init);
    if (response.status === 404) return { status: "ended" };
    const body = (await response.json().catch(() => null)) as
      (T & { error?: string }) | null;
    if (response.ok && body) return { status: "ok", value: body };
    const known = MESSAGES[body?.error ?? ""];
    if (response.status === 429 && !known) {
      const seconds = Number(response.headers.get("retry-after"));
      return {
        status: "refused",
        message: `Das waren zu viele Versuche. Versuche es ${waitText(seconds)} noch einmal.`,
      };
    }
    return { status: "refused", message: known ?? NO_ANSWER };
  } catch {
    return { status: "refused", message: NO_ANSWER };
  }
}

export const readSession = (linkId: string) =>
  ask<GuestState>(guestSessionPath(linkId));

export const join = (linkId: string, secret: string, name: string) =>
  ask<GuestState>(guestJoinPath(linkId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret, name }),
  });

/** The browser forgets the session. Whether it did. */
export const leave = (linkId: string): Promise<boolean> =>
  fetch(guestSessionPath(linkId), { method: "DELETE" }).then(
    ({ ok }) => ok,
    () => false,
  );

export const uploadImage = async (
  linkId: string,
  file: Blob,
): Promise<GuestAnswer<{ fileId: string }>> =>
  file.size > GUEST_LIMITS.imageBytes
    ? { status: "refused", message: IMAGE_TOO_LARGE }
    : ask(guestImagesPath(linkId), { method: "POST", body: file });
