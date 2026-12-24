/**
 * SQL of the name of the place `place` with its own search entry `entry`. That of a personal area
 * depends on who reads it.
 */
export const placeNameSql = (place: string, entry: string) =>
  `CASE WHEN ${place}.kind = 'personal' THEN app.personal_name(${place}.id) ELSE ${entry}.title END`;
