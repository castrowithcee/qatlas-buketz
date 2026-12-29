import { z } from "zod";
import { isSearchable, PEOPLE_TEXT_MAX_LENGTH } from "@/lib/people/rules";

/** How every list of people is searched. `where` names what is compared besides the name. */
export const peopleSearch = (where: string) =>
  z
    .string()
    .max(PEOPLE_TEXT_MAX_LENGTH)
    .refine(isSearchable, "Expected text.")
    .optional()
    .meta({
      description: `Only people who have every word of this somewhere in their name${where}. Case, accents and the spelling of umlauts do not count: u, ue and ü all find ü.`,
    });

/** Of the members of a place. */
export const placeMemberSearch = peopleSearch(
  ", in the name of a group or, where it is shown, in their address of e-mail",
);
