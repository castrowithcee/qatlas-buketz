/** The entry of a menu that copies the address of what the menu belongs to. */
export const COPY = {
  id: "copy",
  label: "Link kopieren",
  icon: "link",
} as const;

export async function copyText(value: string, done: string) {
  try {
    await navigator.clipboard.writeText(value);
    return { tone: "info" as const, text: done };
  } catch {
    const text = `Kopieren nicht möglich. Kopiere von Hand: ${value}`;
    return { tone: "error" as const, text };
  }
}

export async function copyLink(path: string) {
  const url = new URL(path, window.location.href).href;
  const result = await copyText(url, "Link kopiert.");
  return result.tone === "info"
    ? result
    : { ...result, text: `Kopieren nicht möglich. Die Adresse ist ${url}` };
}
