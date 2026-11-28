import type { ClassInfo, FileAnalysis, Language, RouteFact } from "../../../types/analysis.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { escapeRegex } from "./path-utils.js";
import { blankStringAwareComments, callArgsAt, lineIndex } from "./text-scan.js";

/**
 * gRPC servers whose handler class does not extend protoc's generated base.
 * Python and Go register any object with the generated function:
 *
 *   add_MatchServiceServicer_to_server(Referee(), s)     # Python
 *   pb.RegisterMatchServiceServer(s, &referee{})         // Go
 *   pb.RegisterMatchServiceServer(s, new(T))             // Go
 *
 * A language's route extractor reports the call as a `grpc-register` fact (the service named in
 * the function, the handler's type as written). The resolver stamps that service on the unique
 * class of the handler's name, so `grpcServiceOf` returns it and the `.proto` row's spec join
 * finds the class's methods — the same tie a Servicer subclass or an embedded `Unimplemented…Server`
 * already has. A type no unique class carries yields nothing, so a namesake with the rpc's method
 * that no register call names links to nothing.
 */
export const GRPC_REGISTER = "grpc-register";

export interface GrpcRegisterFact {
  /** The service's simple name (`MatchService`). */
  service: string;
  /** The handler's type as written (`Referee`, `referee`). */
  class: string;
}

type Dialect = "python" | "go";

/** `x = Referee()` / `x := &referee{}` / `x := new(T)` → the type name. */
function typeOfVariable(text: string, name: string, dialect: Dialect): string | null {
  const id = escapeRegex(name);
  const re =
    dialect === "python"
      ? new RegExp(String.raw`(?:^|\n)[ \t]*${id}[ \t]*=(?!=)[ \t]*(?:[\w]+\.)*(\w+)[ \t]*\(`)
      : new RegExp(String.raw`\b${id}\s*(?::=|=(?!=))\s*(?:&?(?:[\w]+\.)?(\w+)\s*\{|new\(\s*(?:\*(?:[\w]+\.)?)?(\w+)\s*\))`);
  const hits = new Set([...text.matchAll(new RegExp(re.source, "g"))].map((m) => m[1] ?? m[2]!));
  return hits.size === 1 ? [...hits][0]! : null;
}

/** The argument naming the handler: a constructor, composite literal or `new(T)`, or a variable of one. */
function classOf(arg: string, text: string, dialect: Dialect): string | null {
  const a = arg.trim();
  if (dialect === "python") {
    const direct = /^(?:[\w]+\.)*(\w+)[ \t]*\(/.exec(a);
    if (direct) return direct[1]!;
  } else {
    const lit = /^&?(?:[\w]+\.)?(\w+)[ \t]*\{/.exec(a);
    if (lit) return lit[1]!;
    const nw = /^new\(\s*(?:\*(?:[\w]+\.)?)?(\w+)\s*\)/.exec(a);
    if (nw) return nw[1]!;
  }
  const ident = /^\w+$/.exec(a)?.[0];
  return ident ? typeOfVariable(text, ident, dialect) : null;
}

/** True when `index` sits on a `def` / `func` that declares the generated register function, not a call. */
function isDefinition(text: string, index: number, keyword: string): boolean {
  let i = index;
  while (i > 0 && /[ \t]/.test(text[i - 1]!)) i--;
  if (i < keyword.length) return false;
  if (text.slice(i - keyword.length, i) !== keyword) return false;
  return i === keyword.length || /\W/.test(text[i - keyword.length - 1]!);
}

/** The `grpc-register` facts a file's text states. */
export function grpcRegisterFacts(sourceText: string, dialect: Dialect): RouteFact[] {
  if (!(dialect === "python" ? /Servicer_to_server/.test(sourceText) : /Register\w+Server\(/.test(sourceText))) return [];
  const text = blankStringAwareComments(sourceText, dialect === "python"
    ? { quotes: "\"'", strings: "blank", lineComments: ["#"], unclosedBlockIsText: true }
    : { quotes: "\"'`", strings: "blank" });
  const re = dialect === "python"
    ? /\badd_([A-Za-z_]\w*)Servicer_to_server[ \t]*\(/g
    : /\bRegister([A-Za-z_]\w*)Server[ \t]*\(/g;
  const lineAt = lineIndex(text);
  const out: RouteFact[] = [];
  for (const m of text.matchAll(re)) {
    if (isDefinition(text, m.index!, dialect === "python" ? "def" : "func")) continue;
    const open = m.index! + m[0].length - 1;
    const args = callArgsAt(text, open);
    const handlerArg = dialect === "python" ? args[0] : args[1];
    if (!handlerArg) continue;
    const cls = classOf(handlerArg.text, text, dialect);
    if (!cls) continue;
    out.push({ kind: GRPC_REGISTER, line: lineAt(m.index!), data: { service: m[1]!, class: cls } satisfies GrpcRegisterFact });
  }
  return out;
}

/** The one class of `name` in `language`: the registering file's own first, else unique across that language. */
function uniqueClass(analyses: FileAnalysis[], name: string, own: FileAnalysis, language: Language): ClassInfo | null {
  const all = analyses.flatMap((x) => x.language === language ? x.classes.filter((c) => c.name === name).map((cls) => ({ file: x, cls })) : []);
  const here = all.filter((c) => c.file === own);
  const pick = here.length === 1 ? here : all;
  return pick.length === 1 ? pick[0]!.cls : null;
}

/** Stamp each `grpc-register` fact's service onto the unique handler class, so `grpcServiceOf` reads it. */
export const grpcRegister: RouteResolver = {
  id: "grpc-register",
  languages: ["python", "go"] satisfies Language[],
  // Before the linker; a Servicer-base / Unimplemented-embed tie still wins inside `grpcServiceOf`.
  priority: 50,
  resolve(analyses: FileAnalysis[]): void {
    const services = new Map<ClassInfo, Set<string>>();
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== GRPC_REGISTER) continue;
        const fact = f.data as GrpcRegisterFact;
        const cls = uniqueClass(analyses, fact.class, a, a.language);
        if (!cls) continue;
        (services.get(cls) ?? services.set(cls, new Set()).get(cls)!).add(fact.service);
      }
    }
    for (const [cls, names] of services) {
      if (names.size === 1) cls.grpcService = [...names][0];
    }
  },
};
