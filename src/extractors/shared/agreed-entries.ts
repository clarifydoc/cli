/** The entries of `pairs` as a record: a name two pairs give different values says nothing, so it is left out. */
export function agreedEntries(pairs: Iterable<readonly [string, string]>): Record<string, string> {
  const found = new Map<string, string | null>();
  for (const [name, value] of pairs) found.set(name, !found.has(name) || found.get(name) === value ? value : null);
  return Object.fromEntries([...found].filter((e): e is [string, string] => e[1] !== null));
}
