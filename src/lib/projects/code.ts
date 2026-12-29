/** The code of a project starts the short ids of its tasks, like WEB in WEB-12. */
export const PROJECT_CODE_MIN_LENGTH = 2;
export const PROJECT_CODE_MAX_LENGTH = 6;

const CODE = new RegExp(
  `^[A-Z0-9]{${PROJECT_CODE_MIN_LENGTH},${PROJECT_CODE_MAX_LENGTH}}$`,
);

/** In capitals, null for anything but letters from A to Z and digits. */
export function normalizeProjectCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return CODE.test(code) ? code : null;
}

/** The codes whose short ids are not shown: every project of the code that the account sees hides them. */
export function hiddenShortIdCodes(
  projects: { code: string; hidesShortIds: boolean }[],
): string[] {
  const shown = new Set(
    projects.filter((p) => !p.hidesShortIds).map(({ code }) => code),
  );
  return [
    ...new Set(
      projects.filter((p) => !shown.has(p.code)).map(({ code }) => code),
    ),
  ];
}
