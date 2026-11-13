import { outline } from "./model.js";
import type { Guide } from "./model.js";

/**
 * The guide as Markdown, with the pictures linked beside it: the form a docs
 * repository (Mintlify, Docusaurus, MkDocs) would commit, and the form a
 * diff in a pull request reads best in. The sentences are already Markdown;
 * this only numbers them and puts each picture under its step.
 */
export function guideMarkdown(guide: Guide): string {
  const lines: string[] = [`# ${guide.title}`, ""];
  if (guide.start) lines.push(`Open the app at \`${guide.start.path}\`.`, "");
  for (const item of outline(guide)) {
    if (item.kind === "step") {
      const { step } = item;
      lines.push(`${step.n}. ${step.sentence}`);
      if (step.note) lines.push("", `   ${step.note}`);
      if (step.crop) lines.push("", `   ![Step ${step.n}](${step.crop})`);
      lines.push("");
    } else {
      const { beat } = item;
      lines.push(
        `Then: ${beat.label}.`,
        "",
        `![${beat.label}](${beat.image})`,
        "",
      );
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
