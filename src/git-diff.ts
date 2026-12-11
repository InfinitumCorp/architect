/**
 * `git diff` arguments whose headers can be read back: paths relative to the project folder, always the
 * a/ and b/ prefixes, and non-ASCII names unquoted, whatever the person's git config says.
 */
export const DIFF_CONFIG = ["-c", "core.quotepath=false", "-c", "diff.noprefix=false", "-c", "diff.mnemonicprefix=false"];
export const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--relative", "--src-prefix=a/", "--dst-prefix=b/"];

export function diffArgs(...rest: string[]): string[] {
  return ["--no-pager", ...DIFF_CONFIG, "diff", ...DIFF_FLAGS, ...rest];
}

/**
 * Remove the sections of a unified git diff whose file is AI-ignored. A section whose header cannot be
 * read (a quoted name, a merge conflict's combined diff) is removed too: it might name an ignored file.
 * Text before the first section is kept.
 */
export function dropIgnored(diff: string, ignored: (rel: string) => boolean): string {
  const parts = diff.split(/(?=^diff --(?:git|cc|combined) )/m);
  return parts.filter((p) => {
    if (!/^diff --(?:git|cc|combined) /.test(p)) return true;
    const header = p.split("\n", 1)[0]!.replace(/\r$/, "");
    const combined = /^diff --(?:cc|combined) ([^"].*)$/.exec(header);
    if (combined) return !ignored(combined[1]!);
    if (!header.startsWith("diff --git a/")) return false;
    // "a/x b/y b/z" could be a="x", b="y b/z" or a="x b/y", b="z": a name may contain " b/".
    // Every reading is checked, so an ignored file cannot hide behind an ambiguous header.
    const rest = header.slice("diff --git a/".length);
    const names: string[] = [];
    for (let i = rest.indexOf(" b/"); i >= 0; i = rest.indexOf(" b/", i + 1)) names.push(rest.slice(0, i), rest.slice(i + 3));
    return names.length > 0 && !names.some((n) => !n || ignored(n));
  }).join("");
}
