import { useTranslations } from "next-intl";
import { Chip } from "./chip";
import { Icon } from "./icons";
import { AreaRules } from "./inspection/area-rules";
import type { AreaRulesText } from "./inspection/area-rules-data";
import { personalText, type PersonalOwner } from "./personal-text";

/** Of a project or base in a personal area: where it leads back to, whose it is and what counts there. */
export type PersonalPlace = PersonalOwner & {
  href: string;
  rules: AreaRulesText | null;
};

/** What the head of such a place shows in place of the way to all others of its kind. */
export const personalHead = (personal: PersonalPlace) => ({
  back: { href: personal.href, label: "Zurück zum persönlichen Bereich" },
  crumb: { href: personal.href, label: personalText(personal) },
  // A phone has no crumb.
  badge: personal.rules ? (
    <AreaRules rules={personal.rules} compact />
  ) : (
    <span className="shrink-0 md:hidden">
      <Chip>Persönlich</Chip>
    </span>
  ),
});

/** Tells a personal place from those of the team in a list with both, in words. */
export function PersonalChip(owner: PersonalOwner) {
  return (
    <Chip>
      <Icon name="lock" className="mr-1 size-3 shrink-0" />
      {personalText(owner)}
    </Chip>
  );
}

/** The same where a row has no room for words. */
export function PersonalMark({ own, ownerName }: PersonalOwner) {
  const t = useTranslations("frame.personal");
  const text = own ? t("own") : t("of", { name: ownerName });
  return (
    <span data-tip={text} className="text-muted inline-flex shrink-0">
      <Icon name="lock" className="size-3.5" />
      <span className="sr-only">{text}</span>
    </span>
  );
}
