// JSON strings are YAML scalars, but YAML does not take these characters unescaped.
const UNPRINTABLE = /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g;

const scalar = (value: string) =>
  JSON.stringify(value).replace(
    UNPRINTABLE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** The Markdown file of a page: its title, type and id, then its content. */
export function pageFile(
  page: { id: string; title: string; type: string },
  content: Uint8Array,
): Buffer {
  const head = `---\ntitle: ${scalar(page.title)}\ntype: ${scalar(page.type)}\nid: ${scalar(page.id)}\n---\n\n`;
  return Buffer.concat([Buffer.from(head), content]);
}
