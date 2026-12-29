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

/** What a rank from matchSql is without a match. It is above all others. */
export const NO_MATCH = 1000;

/** Of more letters than that a name is meant and no short form, so that what is left out counts no more. */
const SHORT_MAX = 4;
/** Each letter goes on with the word of the one before or starts a later one: "anbe". */
const initials = (word: string) =>
  `'(.* )?' || regexp_replace(${word}, '(.)(?=.)', '\\1(.* )?', 'g')`;
/** The letters in their order, the first one starts the name: "anbg". */
const inOrder = (word: string) =>
  `' ' || regexp_replace(${word}, '(.)(?=.)', '\\1.*', 'g')`;
/** For each word a regular expression for both spellings. Null for what has more than letters and digits. */
const patterns = (words: string, form: typeof initials, max?: number) =>
  `ARRAY(SELECT CASE WHEN f.plain || f.spelled ~ '^\\w+$' ${max ? `AND char_length(f.plain) <= ${max}` : ""}
                THEN '^(' || ${form("f.plain")} || '|' || ${form("f.spelled")} || ')' END
           FROM unnest(${words}::text[]) WITH ORDINALITY x (word, n)
          CROSS JOIN LATERAL (SELECT ${plain("x.word")} AS plain, ${spelledOut("x.word")} AS spelled) f
          ORDER BY x.n)`;

/**
 * A lateral subquery with the column "rank": 0 when every word starts one of the name, 1 when every word
 * starts one of the name or of what stands beside it, 2 when one is only somewhere inside, NO_MATCH when
 * one is nowhere. Null without words. All arguments are SQL expressions, the words an array. With `short` a
 * word can also be a short form of the name: its initials, with more letters of each, count like a match beside
 * it, and up to four letters that are only in the same order come after all others, a short name first.
 */
export const matchSql = (
  words: string,
  name: string,
  beside: string,
  short = false,
) =>
  `LATERAL (
     SELECT max(CASE WHEN ${holds("k.name", "' ' || ")} THEN 0
                     ${short ? "WHEN s.one ~ w.initials OR s.other ~ w.initials THEN 1" : ""}
                     WHEN ${holds("k.beside", "' ' || ")} THEN 1
                     WHEN ${holds("k.name", "")} OR ${holds("k.beside", "")} THEN 2
                     ${short ? `WHEN s.one ~ w.in_order OR s.other ~ w.in_order THEN 3 + LEAST(char_length(${name}), ${NO_MATCH - 4})` : ""}
                     ELSE ${NO_MATCH} END) AS rank
       FROM (SELECT ${bothWays(name)} AS name, ${bothWays(beside)} AS beside OFFSET 0) k
      ${short ? `CROSS JOIN (SELECT ' ' || ${plain(spaced(name))} AS one, ' ' || ${spelledOut(spaced(name))} AS other OFFSET 0) s` : ""}
      CROSS JOIN unnest(${folded(words, plain)}, ${folded(words, spelledOut)}${short ? `, ${patterns(words, initials)}, ${patterns(words, inOrder, SHORT_MAX)}` : ""}) w (plain, spelled${short ? ", initials, in_order" : ""}))`;

/** The names of the groups of the workspace that the actor sees the account in, as one text. */
export const groupNamesSql = (account: string, workspaceId: string) =>
  `(SELECT string_agg(g.name, ' ') FROM account_group_member gm JOIN account_group g ON g.id = gm.group_id
     WHERE gm.user_id = ${account} AND g.workspace_id = ${workspaceId})`;
