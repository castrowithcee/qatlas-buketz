/** Without server code, so client components can use it too. */

export const MAX_PHONE_BAR = 5;

/** Whether the value may be kept: 1 to 5 of the known names, none of them twice. */
export const isPhoneBar = (
  areas: unknown,
  known: readonly string[],
): areas is string[] =>
  Array.isArray(areas) &&
  areas.length >= 1 &&
  areas.length <= MAX_PHONE_BAR &&
  new Set(areas).size === areas.length &&
  areas.every((area) => known.includes(area as string));
