/** Why something cannot be changed: by nobody, against mistakes, or only by those on a list. */
export type Lock = "locked" | "restricted";

export type LockPerson = {
  kind: "account" | "group";
  id: string;
  name: string;
};

/** Whom something that is restricted is left to. */
export type LockPeople = {
  /** As far as the reader sees them. */
  entered: LockPerson[];
  /** How many there are besides. */
  hidden: number;
  /** Whether it is for what lies below as well. */
  covers: boolean;
  /** Where the list is, when it is none of its own. It is changed there. */
  from: { where: string; name: string; href: string } | null;
};

/** What the list is changed to. Null: everybody with the right may edit. */
export type LockChange =
  | { lock: null | "locked" }
  | {
      lock: "restricted";
      accounts: string[];
      groups: string[];
      covers: boolean;
    };

export const lockPersonName = ({ kind, name }: LockPerson) =>
  kind === "group" ? `Gruppe ${name}` : name;

export const hiddenText = (count: number) => `und ${count} weitere`;
