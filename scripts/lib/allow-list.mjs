import { existsSync, readFileSync } from "node:fs";

/** The exceptions of a check: a JSON file of `{ "<key>": "reason" }`, or none where there is no such file. */
export function allowList(path) {
  const reasons = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const used = new Set();
  return {
    /** Whether the list gives a reason for `key`. An entry without one excuses nothing; either way it is then in use. */
    allows(key) {
      if (!Object.hasOwn(reasons, key)) return false;
      used.add(key);
      return !!reasons[key];
    },
    /** The entries nothing asked for, as `[key, reason]`: each would excuse the next finding of its key. Read it last. */
    unused: () => Object.entries(reasons).filter(([key]) => !used.has(key)),
  };
}
