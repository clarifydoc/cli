import type { ClassInfo, FileAnalysis } from "../types/analysis.js";

/** The simple name of a written type (`league.Action<T>` and `Outer::Action` are `Action`). */
const simple = (name: string): string => name.replace(/<.*$/s, "").split(/\.|::/).pop()!;

/** Whether a method is only a signature: it calls nothing and ends on its first line (a `default` or `static` method has a body). */
const isSignature = (m: ClassInfo["methods"][number]): boolean => m.calls.length === 0 && m.endLine === m.line;

/**
 * Which project types a closure or lambda argument can stand for (`CallInfo.argKinds` `->N`): `true` for an interface that
 * has exactly one method without a body and extends nothing (a functional interface), `false` for a type no closure becomes
 * (a class that is not abstract, an enum), `null` for what the project's declarations do not settle (an interface with
 * several bodiless methods, an abstract class, a name the project declares twice in different ways, a name it does not
 * declare). Looked up by simple name, as the overload pass names a parameter's type.
 */
export function lambdaTargets(analyses: readonly FileAnalysis[]): (name: string) => boolean | null {
  const byName = new Map<string, boolean | null>();
  for (const a of analyses) {
    for (const cls of a.classes) {
      const name = simple(cls.name);
      const kind = cls.kind ?? "class";
      let verdict: boolean | null = null;
      if (kind === "interface") verdict = cls.methods.filter(isSignature).length === 1 && !cls.extends && cls.implements.length === 0 ? true : null;
      else if ((kind === "class" || kind === "enum") && !cls.abstract) verdict = false;
      byName.set(name, byName.has(name) && byName.get(name) !== verdict ? null : verdict);
    }
  }
  return (name) => byName.get(simple(name)) ?? null;
}
