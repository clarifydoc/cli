/** The items of each key, keys and items in the order they come. */
export function grouped<K, T>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    (out.get(key) ?? out.set(key, []).get(key)!).push(item);
  }
  return out;
}
