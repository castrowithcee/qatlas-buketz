import data from "emojibase-data/de/data.json";
import messages from "emojibase-data/de/messages.json";

/** Only the loaded part of the picker imports this: the data is large. */

/** The data is ahead of the Unicode version of the server, which refuses what it does not know. */
const NEWEST = 17;
/** Parts of other emojis, such as a skin tone, which are none by themselves. */
const PARTS = "component";

export type Emoji = { id: string; name: string; detail: string };
export type EmojiGroup = { name: string; emojis: Emoji[] };

export const EMOJI_GROUPS: EmojiGroup[] = messages.groups
  .filter(({ key }) => key !== PARTS)
  .map(({ order, message }) => ({
    name: message,
    emojis: data
      .filter((one) => one.group === order && one.version <= NEWEST)
      .sort((a, b) => a.order! - b.order!)
      .map(({ emoji, label, tags }) => ({
        id: emoji,
        name: label,
        detail: `${tags?.join(" ") ?? ""} ${emoji}`,
      })),
  }));
