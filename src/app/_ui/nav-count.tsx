import type { NavCounts, NavEntry } from "./nav-entries";
import { OpenTasksBadge, OpenTasksText } from "./open-tasks";
import { UnreadBadge, UnreadText } from "./unread";

type Props = { of: NavEntry; counts: NavCounts };

/** The number of an entry, for the eye. */
export function CountBadge({ of: { count }, counts }: Props) {
  if (!count) return null;
  const Badge = count === "openTasks" ? OpenTasksBadge : UnreadBadge;
  return <Badge count={counts[count]} />;
}

/** The same for a screen reader, behind the name of the link. */
export function CountText({ of: { count }, counts }: Props) {
  if (!count) return null;
  const Text = count === "openTasks" ? OpenTasksText : UnreadText;
  return <Text count={counts[count]} />;
}
