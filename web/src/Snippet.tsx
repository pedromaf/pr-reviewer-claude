import type { ReactElement } from "react";
import { theme } from "antd";

import type { SnippetLine } from "./api.ts";

export function Snippet({ lines }: { lines: SnippetLine[] }): ReactElement {
  const { token } = theme.useToken();
  const background = (kind: SnippetLine["kind"]): string | undefined =>
    kind === "added" ? token.colorSuccessBg : kind === "removed" ? token.colorErrorBg : undefined;

  return (
    <div style={{ overflowX: "auto", fontFamily: "monospace", fontSize: 12, lineHeight: "18px" }}>
      {lines.map((line, index) => (
        <div key={index} style={{ display: "flex", background: background(line.kind), minWidth: "fit-content" }}>
          <span style={{ width: 40, textAlign: "right", paddingInlineEnd: 6, color: token.colorTextQuaternary, flex: "none" }}>
            {line.oldLine ?? ""}
          </span>
          <span style={{ width: 40, textAlign: "right", paddingInlineEnd: 6, color: token.colorTextQuaternary, flex: "none" }}>
            {line.newLine ?? ""}
          </span>
          <span style={{ width: 14, flex: "none", color: token.colorTextTertiary }}>
            {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
          </span>
          <span style={{ whiteSpace: "pre", paddingInlineEnd: 10 }}>{line.text}</span>
        </div>
      ))}
    </div>
  );
}
