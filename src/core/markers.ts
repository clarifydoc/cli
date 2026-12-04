/**
 * What a plugin derived about a class, function or property (`ClassInfo.markers`). A scan written before markers had
 * their own field keeps them in `decorators`, bare and lowercase (`entity`, `typeorm`, `table:users`) beside the
 * source's own text; reading one of those finished scans gives the same list, in the order it was written.
 */
const OLD_MARKER = /^[a-z][a-z0-9-]*(?::\S*)?$/;

export function markersOf(item: { markers?: readonly string[]; decorators?: readonly string[] }): readonly string[] {
  return item.markers ?? (item.decorators ?? []).filter((d) => OLD_MARKER.test(d));
}
