/** Line-ending helpers shared by the local and GitHub file tools (no Node APIs: the Worker uses them too). */

/** True when a file's line endings are CRLF (more \r\n than bare \n). */
export function usesCrlf(text: string): boolean {
  const crlf = text.split("\r\n").length - 1;
  return crlf > 0 && crlf >= text.split("\n").length - 1 - crlf;
}

/** Text with every line ending as CRLF. */
export function toCrlf(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}
