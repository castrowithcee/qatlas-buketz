import { Extension } from "@tiptap/core";

/** What Enter and Tab do where the default would break the format or not go on with a list. */
export const Keyboard = Extension.create({
  name: "pageKeyboard",
  addKeyboardShortcuts() {
    const { editor } = this;
    const parentType = () => editor.state.selection.$from.parent.type.name;
    const lineBreak = () =>
      parentType() !== "detailsSummary" &&
      editor.commands.insertContent({ type: "hardBreak" });
    return {
      Enter: () => {
        const parent = parentType();
        if (parent === "tableCell" || parent === "tableHeader") {
          return lineBreak();
        }
        return (
          parent === "detailsSummary" ||
          editor.commands.splitListItem("listItem") ||
          editor.commands.splitListItem("taskItem")
        );
      },
      "Shift-Enter": () => editor.commands.newlineInCode() || lineBreak(),
      Tab: () =>
        editor.commands.sinkListItem("listItem") ||
        editor.commands.sinkListItem("taskItem"),
      "Shift-Tab": () =>
        editor.commands.liftListItem("listItem") ||
        editor.commands.liftListItem("taskItem"),
    };
  },
});
