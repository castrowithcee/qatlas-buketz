/** File names for downloads and ZIP entries, made from titles that others wrote. */

const NAME_MAX_BYTES = 100;
// Controls, separators, marks that reverse text and what Windows or a path takes.
const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}<>:"/\\|?*]+/gu;
const RESERVED =
  /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\.|$)/i;

/** A base name without extension that every system takes as one plain file. */
export function safeBaseName(title: string, fallback: string): string {
  let name = title
    .normalize("NFC")
    .replace(FORBIDDEN, "-")
    .replace(/\s+/g, " ")
    .replace(/\.{2,}/g, ".");
  let bytes = 0;
  let cut = "";
  for (const char of name) {
    bytes += Buffer.byteLength(char);
    if (bytes > NAME_MAX_BYTES) break;
    cut += char;
  }
  name = cut.replace(/^[. ]+|[. ]+$/g, "");
  if (name === "") return fallback;
  return RESERVED.test(name) ? `_${name}` : name;
}

/** A name that every system takes, with the extension of the file. */
export function nameInArchive(fileName: string): string {
  const extension = /\.[a-z0-9]{1,10}$/i.exec(fileName)?.[0] ?? "";
  const base = fileName.slice(0, fileName.length - extension.length);
  return safeBaseName(base, "Datei") + extension;
}

/** Appends a number until the name is new, also to a system that ignores case. */
export function uniqueNames() {
  const taken = new Set<string>();
  return (base: string, extension: string) => {
    for (let number = 1; ; number++) {
      const name = `${base}${number === 1 ? "" : ` (${number})`}${extension}`;
      const key = name.toUpperCase().toLowerCase();
      if (!taken.has(key)) {
        taken.add(key);
        return name;
      }
    }
  };
}
