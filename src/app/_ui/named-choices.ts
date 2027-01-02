/**
 * Those that can be chosen, or taken away, as the lists of tasks name them. Not in a file for the browser, as the server
 * calls it as well.
 */
export const namedChoices = <T extends { name: string; active: boolean }>(
  choices: readonly T[],
) =>
  choices.map((choice) => ({
    ...choice,
    name: choice.active ? choice.name : `${choice.name} (deaktiviert)`,
  }));
