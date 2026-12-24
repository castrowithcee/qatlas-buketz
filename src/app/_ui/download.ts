/** Saves what the address answers with; the session cookie goes along. */
export function download(href: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = "";
  link.click();
}
