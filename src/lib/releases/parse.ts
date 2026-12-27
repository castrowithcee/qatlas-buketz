/** Reading a release of Buketz and comparing versions. The texts come from outside. */
const SEMVER =
  /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(-[0-9A-Za-z.-]{1,50})?(\+[0-9A-Za-z.-]{1,50})?$/;
// As .github/workflows/release.yml writes it above the German notes.
const HEADING = "## Neuerungen (Deutsch)";
export const MAX_NOTES_LENGTH = 2000;

function parseVersion(text: string) {
  const match = SEMVER.exec(text);
  return (
    match && {
      core: [Number(match[1]), Number(match[2]), Number(match[3])] as const,
      prerelease: match[4] !== undefined,
    }
  );
}

/** candidate is a final version. Nothing is newer than what is no version, such as "dev". */
export function isNewer(candidate: string, running: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(running);
  if (!a || !b || a.prerelease) return false;
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i]! > b.core[i]!;
  }
  // A final version comes after its pre-releases.
  return b.prerelease;
}

/** The lines "- Text" below the heading, without their dash, as long as they fit. */
function readNotes(body: string): string[] {
  const lines = body.split(/\r\n|\r|\n/);
  const start = lines.findIndex((line) => line.trimEnd() === HEADING);
  const notes: string[] = [];
  if (start < 0) return notes;
  let length = 0;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    if (!line.startsWith("- ")) continue;
    const text = line
      .slice(2)
      .toWellFormed()
      .replace(/\p{Cc}/gu, " ")
      .trim();
    if (!text) continue;
    length += text.length + 3;
    if (length - 1 > MAX_NOTES_LENGTH) break;
    notes.push(text);
  }
  return notes;
}

/** Null for a tag that is no final version. notes are one per line. */
export function parseRelease(
  tag: string,
  body: string,
): { version: string; notes: string } | null {
  const version = parseVersion(tag);
  if (!version || version.prerelease) return null;
  return { version: version.core.join("."), notes: readNotes(body).join("\n") };
}
