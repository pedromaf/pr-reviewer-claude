const CASE = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;

function attribute(attributes: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(attributes);
  return match === null ? "" : (match[2] ?? match[3] ?? "");
}

const decode = (text: string): string =>
  text.replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

export type JUnitSummary = { total: number; failing: string[] };

export function readJUnit(xml: string): JUnitSummary {
  const failing = new Set<string>();
  let total = 0;
  for (const match of xml.matchAll(CASE)) {
    total++;
    const body = match[3] ?? "";
    if (!/<(failure|error)\b/.test(body)) continue;
    const attributes = match[1] ?? "";
    const owner = attribute(attributes, "classname") || attribute(attributes, "file");
    const name = attribute(attributes, "name");
    failing.add(decode(owner === "" ? name : `${owner} › ${name}`));
  }
  return { total, failing: [...failing].sort() };
}

export function regressions(before: readonly string[], after: readonly string[]): string[] {
  const known = new Set(before);
  return after.filter((test) => !known.has(test));
}
