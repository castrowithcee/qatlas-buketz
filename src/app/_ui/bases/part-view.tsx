import { ButtonView } from "./button-view";
import { FormView } from "./form-view";
import type { LivePart } from "./live-bases";

/** What a block of a page shows of a base in place of its entries. */
export function PartView({
  part,
  onChange,
  pageId,
  ...block
}: {
  workspaceId: string;
  pageId: string;
  baseId: string;
  name: string;
  isPageLocked: boolean;
  round: number;
  part: LivePart;
  /** Missing where the page is only read. */
  onChange?: (part: LivePart) => void;
}) {
  if (part.type === "button") {
    return (
      <ButtonView
        {...block}
        button={part}
        onChange={
          onChange && ((button) => onChange({ type: "button", ...button }))
        }
      />
    );
  }
  return (
    <FormView
      key={part.formId}
      {...block}
      pageId={pageId}
      formId={part.formId}
      onChange={onChange && ((formId) => onChange({ type: "form", formId }))}
    />
  );
}
