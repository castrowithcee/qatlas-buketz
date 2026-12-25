/**
 * What a guest is: somebody without an account who has the link to one board. Without database
 * access, so client components can use it too.
 */

/** Every limit of links and guests. */
export const GUEST_LIMITS = {
  /** Of links to one board that have not expired. */
  linksPerBoard: 10,
  /** Until a link expires, unless somebody says otherwise. The database refuses more than the second. */
  linkDays: 7,
  linkMaxDays: 90,
  /** Of one session, which never outlives its link. Opening the link again gives another one. */
  sessionHours: 8,
  /** Per link, for whoever holds the connections. */
  guestsAtOnce: 50,
  sessionsPerHour: 200,
  /** Connections at once: of one session, to one board, from one address and of all guests together. */
  sessionConnections: 4,
  boardConnections: 100,
  addressConnections: 100,
  connections: 300,
  /** Per address and minute, for a whole workshop behind one: requests, and attempts to connect. */
  addressRequests: 1_200,
  addressConnects: 300,
  /** Per address and quarter of an hour. Only those that did not let anybody in count. */
  failedJoins: 60,
  /** Per session, what was refused by the storage included. */
  images: 20,
  imageBytes: 5_000_000,
  sessionImageBytes: 50_000_000,
  linkImageBytes: 500_000_000,
  /** Of stored changes. After that the guest only looks. Hours of moving things around take a tenth of it. */
  sessionDrawnBytes: 50_000_000,
  linkDrawnBytes: 500_000_000,
  /** Versions of a board from before the first change of a guest, per hour. */
  versionsPerHour: 6,
  /** Of Yjs, per session and document of the board. Each time the board is opened anew takes one. */
  clientIds: 100,
  /** Changes that no browser of the app sends. The last one ends the session. */
  refusals: 3,
  /** What one change may consist of: twice the entries of as many new elements as fit into a message. */
  changeEntries: 20_000,
  /** To try out what is stored together. 4,000 new elements take about a quarter of it. */
  changeMs: 500,
  /** What everything sent by guests may take of the service, for one board. */
  busyShare: 0.25,
} as const;

export const GUEST_NAME_MAX_LENGTH = 60;

/**
 * What a guest wants to be called, in one line and without anything that nobody sees; null when
 * nothing is left or it is too long. It proves nothing, so it never stands without the word "Gast".
 */
export function normalizeGuestName(input: string): string | null {
  const name = input
    .slice(0, 10 * GUEST_NAME_MAX_LENGTH)
    .toWellFormed()
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, "")
    // Piled up, they would cover what stands beside the name.
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/ +/g, " ")
    .trim();
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) &&
    [...name].length <= GUEST_NAME_MAX_LENGTH
    ? name
    : null;
}
