import { balancedArgs, splitTopLevelCommas } from "../shared/text-scan.js";

const JAVA_LITERAL = /^([A-Za-z_$][\w$]*)\.class$/;
const KOTLIN_LITERAL = /^([A-Za-z_]\w*)::class(?:\.java)?$/;

/**
 * The class literals handed to the first call of a call name's receiver chain, one entry per argument, null where an
 * argument is no literal (`registry.get(Club.class).getName` and `get(Club::class.java).name` → `["Club"]`);
 * undefined when the name has no receiver call or none of its arguments is a literal. Core binds a type parameter from
 * a literal only through the callee's `generic.params` entry at that position (`CallInfo.chainArgTypes`). A literal
 * written through a package or an owner (`com.lib.Club.class`) names no class the project's namesake could be told from,
 * so it is no literal here.
 */
export function chainClassLiterals(callName: string): Array<string | null> | undefined {
  const open = callName.indexOf("(");
  if (open <= 0 || callName.startsWith("new ")) return undefined;
  // A name's leaf carries no parentheses: the first group belongs to a receiver segment, written before the leaf's dot.
  const group = balancedArgs(callName, open);
  if (!group || group.end >= callName.length || callName[group.end] !== ".") return undefined;
  const literals = splitTopLevelCommas(group.args).map((arg) => {
    const text = arg.replace(/\s+/g, "");
    const m = JAVA_LITERAL.exec(text) ?? KOTLIN_LITERAL.exec(text);
    return m ? m[1]! : null;
  });
  return literals.some((l) => l) ? literals : undefined;
}
