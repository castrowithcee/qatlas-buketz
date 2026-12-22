/** Names offered for a time zone; others the server knows are accepted too. */
export const timeZones = () => ["UTC", ...Intl.supportedValuesOf("timeZone")];
