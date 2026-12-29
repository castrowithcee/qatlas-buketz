// JSON strings are YAML scalars, but YAML does not take these characters unescaped.
const UNPRINTABLE = /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g;

const scalar = (value: string) =>
  JSON.stringify(value).replace(
    UNPRINTABLE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** The Markdown file of a page: its title, type, labels and id, then its content. */
export function pageFile(
  page: {
    id: string;
    title: string;
    /** Deprecated, see labels. */
    type: string;
    /** Their names. */
    labels: readonly string[];
  },
  content: Uint8Array,
): Buffer {
  const head = `---\ntitle: ${scalar(page.title)}\ntype: ${scalar(page.type)}\nlabels: [${page.labels.map(scalar).join(", ")}]\nid: ${scalar(page.id)}\n---\n\n`;
  return Buffer.concat([Buffer.from(head), content]);
}

/** The Markdown file of a project: what it says about itself, then its description. */
export function projectFile(project: {
  id: string;
  name: string;
  status: string | null;
  lead: string | null;
  startDate: string | null;
  targetDate: string | null;
  color: string | null;
  links: readonly { label: string; url: string }[];
  description: string;
}): Buffer {
  const line = (key: string, value: string | null) =>
    `${key}: ${value === null ? "null" : scalar(value)}\n`;
  const links = project.links
    .map(
      ({ label, url }) =>
        `\n  - label: ${scalar(label)}\n    url: ${scalar(url)}`,
    )
    .join("");
  const head = [
    line("title", project.name),
    line("id", project.id),
    line("status", project.status),
    line("lead", project.lead),
    line("startDate", project.startDate),
    line("targetDate", project.targetDate),
    line("color", project.color),
    `links:${links || " []"}\n`,
  ].join("");
  return Buffer.from(`---\n${head}---\n\n${project.description}`);
}
