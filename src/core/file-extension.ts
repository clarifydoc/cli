/** The extension of a posix path, lowercased, with its dot ("" when none, or when the only dot is in a folder name). */
export function extensionOf(path: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  return dot > slash ? path.slice(dot).toLowerCase() : "";
}
