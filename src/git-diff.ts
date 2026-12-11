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
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(header);
    return !!m && !(ignored(m[1]!) || ignored(m[2]!));
  }).join("");
}
