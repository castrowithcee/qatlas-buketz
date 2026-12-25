import type { SendAnswer } from "./answers";

export const jsonOf = async (response: Response) =>
  (await response.json().catch(() => ({}))) as {
    id?: string;
    error?: { code?: string; field?: string };
  };

/** Sends a form to its address in the API, of an app or of a page. */
export async function sendForm(
  path: string,
  values: Record<string, unknown>,
  key: string,
): Promise<SendAnswer> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ values }),
  });
  const { status } = response;
  if (status === 204) return { status: "sent" };
  // Neither is stored under the key, and nothing was done.
  if (status === 401 || status === 429) return { status: "later" };
  if (status >= 500 || status < 400) {
    throw new Error(`The form answered ${status}`);
  }
  const { error } = await jsonOf(response);
  if (status === 404) return { status: "gone" };
  if (error?.code === "form_unavailable" || error?.code === "base_locked") {
    return { status: "closed" };
  }
  if (status === 400 && error?.field?.startsWith("values.")) {
    return { status: "invalid", fieldId: error.field.slice("values.".length) };
  }
  return { status: "refused" };
}
