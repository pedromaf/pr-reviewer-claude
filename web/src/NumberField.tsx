import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { App as AntApp, Input } from "antd";

import { useTranslate } from "./i18n.ts";

export function NumberField({
  value,
  min,
  max,
  onCommit,
  suffix,
}: {
  value: number | undefined;
  min: number;
  max: number;
  onCommit: (value: number) => void;
  suffix?: string;
}): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const [text, setText] = useState(value === undefined ? "" : String(value));

  useEffect(() => {
    setText(value === undefined ? "" : String(value));
  }, [value]);

  const commit = (): void => {
    const next = Number.parseInt(text, 10);
    if (text === "" || Number.isNaN(next) || next < min || next > max) {
      if (text !== "") message.warning(t("numberOutOfRange", { min, max }));
      setText(value === undefined ? "" : String(value));
      return;
    }
    if (next !== value) onCommit(next);
  };

  return (
    <Input
      style={{ width: 240 }}
      inputMode="numeric"
      value={text}
      suffix={suffix}
      onChange={(event) => setText(event.target.value.replace(/\D/g, ""))}
      onBlur={commit}
      onPressEnter={commit}
    />
  );
}
