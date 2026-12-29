/**
 * How names and what somebody types are compared, in SQL: without case and accents. An umlaut counts in both
 * spellings, so "u", "ue" and "ü" all find "ü".
 */

/** They part a name into words. */
const MARKS = "-_.,:;/()[]’'\"@+&";
const spaced = (value: string) =>
  `translate(normalize(${value}), '${MARKS.replaceAll("'", "''")}', '${" ".repeat(MARKS.length)}')`;

const plain = (value: string) => `lower(app.unaccent(${value}))`;
const spelledOut = (value: string) =>
  `lower(app.unaccent(replace(replace(replace(lower(${value}), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue')))`;

/** Also the order of a list of people. */
export const plainName = (value: string) => plain(spaced(value));

const bothWays = (value: string) =>
  `' ' || ${plain(spaced(value))} || ' ' || ${spelledOut(spaced(value))}`;
// They come from searchWords, already composed and without marks.
const folded = (words: string, spelling: typeof plain) =>
  `ARRAY(SELECT ${spelling("x.word")} FROM unnest(${words}::text[]) WITH ORDINALITY x (word, n) ORDER BY x.n)`;
const holds = (key: string, start: "" | "' ' || ") =>
  `strpos(${key}, ${start}w.plain) > 0 OR strpos(${key}, ${start}w.spelled) > 0`;

/** What a rank from matchSql is without a match. */
export const NO_MATCH = 3;

/**
 * A lateral subquery with the column "rank": 0 when every word starts one of the name, 1 when every word
 * starts one of the name or of what stands beside it, 2 when one is only somewhere inside, NO_MATCH when
 * one is nowhere. Null without words. All arguments are SQL expressions, the words an array.
 */
export const matchSql = (words: string, name: string, beside: string) =>
  `LATERAL (
     SELECT max(CASE WHEN ${holds("k.name", "' ' || ")} THEN 0
                     WHEN ${holds("k.beside", "' ' || ")} THEN 1
                     WHEN ${holds("k.name", "")} OR ${holds("k.beside", "")} THEN 2
                     ELSE ${NO_MATCH} END) AS rank
       FROM (SELECT ${bothWays(name)} AS name, ${bothWays(beside)} AS beside OFFSET 0) k
      CROSS JOIN unnest(${folded(words, plain)}, ${folded(words, spelledOut)}) w (plain, spelled))`;

/** The names of the groups of the workspace that the actor sees the account in, as one text. */
export const groupNamesSql = (account: string, workspaceId: string) =>
  `(SELECT string_agg(g.name, ' ') FROM account_group_member gm JOIN account_group g ON g.id = gm.group_id
     WHERE gm.user_id = ${account} AND g.workspace_id = ${workspaceId})`;
