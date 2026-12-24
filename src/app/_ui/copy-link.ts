/** The entry of a menu that copies the address of what the menu belongs to. */
export const COPY = {
  id: "copy",
  label: "Link kopieren",
  icon: "link",
} as const;

export async function copyLink(path: string) {
  const url = new URL(path, window.location.href).href;
  try {
    await navigator.clipboard.writeText(url);
    return { tone: "info" as const, text: "Link kopiert." };
  } catch {
    const text = `Kopieren nicht möglich. Die Adresse ist ${url}`;
    return { tone: "error" as const, text };
  }
}
