/**
 * Calls a frontend makes to an on-chain contract's function by name (`FileAnalysis.contractCalls`), and the resolver
 * that joins each to the Solidity function it names (`dispatch:contract-call`).
 *
 *     useReadContract({ address, abi: clubAbi, functionName: "balance", args: [who] })   // wagmi
 *     writeContractAsync({ ...league, functionName: "buy", args: [id] })                         // league = { address, abi }
 *     client.readContract({ address, abi: squadAbi, functionName: "crest" })          // viem
 *     const token = new Contract(address, clubTokenAbi, signer); token.mint(to, 1)               // ethers
 *     send({ functionName: "cancelTransfer", args: [id] })                                        // a project wrapper
 *
 * The extractor states the name and the ABI it was handed. A `functionName` string in any other object (a logger's
 * `{ functionName: "onClick" }`) is no site: it needs an `abi`, a contract hook or method of the library around it, or
 * an `args` array beside it (a wrapper's options, `via: "named"`).
 */

import type { Node, Tree } from "web-tree-sitter";
import type { ContractCallSite, FileAnalysis, FunctionInfo, Language, SymbolLink } from "../../../types/analysis.js";
import type { DispatchResolver, DispatchRun } from "../../dispatch/base.js";
import { byOrdinal } from "../../../core/ordinal.js";
import { isTestFile } from "../../../core/test-file-detector.js";
import { innermostAt, spansOf, type SymbolSpan } from "./dispatch.js";

/** The library calls whose options object names a contract function: wagmi hooks and actions, viem actions. */
const CONTRACT_CALLEE = /^(?:use)?(?:Read|Write|Simulate|Watch)Contracts?(?:Async)?$|^(?:read|write|simulate|estimate|multicall|getContract)\w*$/i;
/** Methods of an ethers/viem contract object that are not the contract's own functions. */
const INSTANCE_NOT_FUNCTIONS = new Set([
  "connect", "attach", "getAddress", "deployed", "waitForDeployment", "on", "off", "once", "removeAllListeners", "queryFilter",
  "interface", "runner", "target", "address", "abi", "read", "write", "simulate", "estimateGas", "events", "getFunction", "getEvent",
  "listenerCount", "listeners", "emit", "fallback", "then", "catch", "finally", "toString", "toJSON",
]);

const unquote = (node: Node | null): string | null => {
  if (!node) return null;
  if (node.type === "string") {
    const text = node.text;
    return text.length >= 2 && !text.includes("\n") ? text.slice(1, -1) : null;
  }
  if (node.type === "template_string" && !node.text.includes("${")) return node.text.slice(1, -1);
  return null;
};

/** `as const`, `satisfies T`, `await`, parentheses around a value. */
function unwrap(node: Node | null): Node | null {
  let n = node;
  while (n && (n.type === "as_expression" || n.type === "satisfies_expression" || n.type === "await_expression" || n.type === "parenthesized_expression" || n.type === "non_null_expression")) {
    n = n.namedChildren.find((c): c is Node => !!c && c.type !== "type_annotation" && !/type$/.test(c.type)) ?? null;
  }
  return n;
}

/** The ABI an expression names: `clubAbi`, `abis.club` (its last segment), `Club__factory.abi` (the factory's name). */
function abiName(node: Node | null): string | null {
  const n = unwrap(node);
  if (!n) return null;
  if (n.type === "identifier" || n.type === "shorthand_property_identifier") return n.text;
  if (n.type === "member_expression") {
    const object = n.childForFieldName("object");
    const property = n.childForFieldName("property")?.text;
    if (property === "abi" && object?.type === "identifier") return object.text;
    // `deployments.club.abi`: the contract is the member before `abi`.
    if (property === "abi" && object?.type === "member_expression") return object.childForFieldName("property")?.text ?? null;
    return property ?? null;
  }
  return null;
}

function keyOf(pair: Node): string | null {
  const key = pair.childForFieldName("key");
  if (!key) return null;
  return key.type === "string" ? key.text.slice(1, -1) : key.text;
}

/** The abi of the object literal `obj`: its own `abi` pair, or that of the module-level object a spread names. */
function abiOfObject(obj: Node, modules: Map<string, Node>, depth = 0): string | null {
  for (const child of obj.namedChildren) {
    if (!child) continue;
    if (child.type === "pair" && keyOf(child) === "abi") return abiName(child.childForFieldName("value"));
    if (child.type === "shorthand_property_identifier" && child.text === "abi") return "abi";
    if (child.type === "spread_element" && depth < 2) {
      const target = unwrap(child.namedChildren[0] ?? null);
      const held = target?.type === "identifier" ? modules.get(target.text) : undefined;
      if (held?.type === "object") {
        const found = abiOfObject(held, modules, depth + 1);
        if (found) return found;
      }
    }
  }
  return null;
}

function hasKey(obj: Node, name: string): boolean {
  return obj.namedChildren.some((c) => !!c && ((c.type === "pair" && keyOf(c) === name) || (c.type === "shorthand_property_identifier" && c.text === name)));
}

function calleeName(call: Node | null): string | null {
  const fn = call?.childForFieldName("function");
  if (!fn) return null;
  if (fn.type === "identifier") return fn.text;
  if (fn.type === "member_expression") return fn.childForFieldName("property")?.text ?? null;
  return null;
}

export function contractCalls(tree: Tree, sourceText: string): ContractCallSite[] {
  const options = sourceText.includes("functionName");
  const instances = /\bContract\s*\(|\bgetContract\s*\(/.test(sourceText);
  if (!options && !instances) return [];
  const root = tree.rootNode;
  const out: ContractCallSite[] = [];
  const seen = new Set<string>();
  // `const club = await viem.deployContract("ClubToken")`, `getContractAt("ClubToken", address)`: a name that is the contract's.
  const deployed = new Map<string, string>();
  for (const d of root.descendantsOfType("variable_declarator")) {
    const name = d?.childForFieldName("name");
    const value = unwrap(d?.childForFieldName("value") ?? null);
    if (name?.type !== "identifier" || value?.type !== "call_expression" || !/^(?:deployContract|getContractAt|getContractFactory|deployProxy)$/.test(calleeName(value) ?? "")) continue;
    const first = unquote(value.childForFieldName("arguments")?.namedChildren[0] ?? null);
    if (first && /^[A-Za-z_$][\w$]*$/.test(first)) deployed.set(name.text, first);
  }
  const add = (site: ContractCallSite) => {
    // The ABI of a held contract is the contract it was deployed as; a bare `abi` names nothing.
    if (site.abi) {
      const held = deployed.get(site.abi);
      if (held) site = { ...site, abi: held };
      else if (site.abi === "abi") delete site.abi;
    }
    const key = `${site.line}\0${site.functionName}\0${site.via}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(site);
  };

  // Module-level objects a spread can name (`const league = { address, abi: clubAbi } as const`).
  const modules = new Map<string, Node>();
  for (const stmt of root.namedChildren) {
    const decl = stmt?.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (decl?.type !== "lexical_declaration" && decl?.type !== "variable_declaration") continue;
    for (const d of decl.namedChildren) {
      const name = d?.type === "variable_declarator" ? d.childForFieldName("name") : null;
      const value = name?.type === "identifier" ? unwrap(d!.childForFieldName("value")) : null;
      if (name && value?.type === "object") modules.set(name.text, value);
    }
  }

  if (options) {
    for (const pair of root.descendantsOfType("pair")) {
      if (!pair || keyOf(pair) !== "functionName") continue;
      const functionName = unquote(pair.childForFieldName("value"));
      const obj = pair.parent;
      if (!functionName || obj?.type !== "object" || !/^[A-Za-z_$][\w$]*$/.test(functionName)) continue;
      const abi = abiOfObject(obj, modules);
      const call = obj.parent?.type === "arguments" ? obj.parent.parent : null;
      const callee = call?.type === "call_expression" ? calleeName(call) : null;
      const line = pair.startPosition.row + 1;
      const argsPair = obj.namedChildren.find((c) => c?.type === "pair" && keyOf(c) === "args");
      const argsValue = unwrap(argsPair?.childForFieldName("value") ?? null);
      const argCount = argsValue?.type === "array" && !argsValue.namedChildren.some((c) => c?.type === "spread_element") ? argsValue.namedChildren.filter((c) => c && c.type !== "comment").length : undefined;
      // An `abi` counts only as a name (an identifier or member); `abi: 1` or a literal array states none.
      const via = abi || (callee && CONTRACT_CALLEE.test(callee)) ? "options" : hasKey(obj, "args") ? "named" : null;
      if (via) add({ functionName, ...(abi ? { abi } : {}), via, line, ...(argCount !== undefined ? { argCount } : {}) });
    }
  }

  if (instances) {
    // Objects built from an ABI: `new Contract(address, abi, runner)`, `getContract({ address, abi, client })`.
    const bound = new Map<string, string | null>();
    for (const d of root.descendantsOfType("variable_declarator")) {
      const name = d?.childForFieldName("name");
      const value = unwrap(d?.childForFieldName("value") ?? null);
      if (!d || name?.type !== "identifier" || !value) continue;
      if (value.type === "new_expression") {
        const ctor = value.childForFieldName("constructor");
        const ctorName = ctor?.type === "member_expression" ? ctor.childForFieldName("property")?.text : ctor?.text;
        if (ctorName !== "Contract") continue;
        const args = value.childForFieldName("arguments")?.namedChildren ?? [];
        bound.set(name.text, abiName(args[1] ?? null));
      } else if (value.type === "call_expression" && calleeName(value) === "getContract") {
        const arg = value.childForFieldName("arguments")?.namedChildren[0];
        bound.set(name.text, arg?.type === "object" ? abiOfObject(arg, modules) : null);
      }
    }
    if (bound.size > 0) {
      for (const call of root.descendantsOfType("call_expression")) {
        let fn = call?.childForFieldName("function") ?? null;
        if (fn?.type !== "member_expression") continue;
        let method = fn.childForFieldName("property")?.text;
        let object = fn.childForFieldName("object");
        // `token.read.balanceOf(…)`, `token.write.mint(…)`, `token.mint.staticCall(…)`.
        if (object?.type === "member_expression" && /^(?:read|write|simulate|estimateGas)$/.test(object.childForFieldName("property")?.text ?? "")) object = object.childForFieldName("object");
        else if (method && /^(?:staticCall|estimateGas|populateTransaction)$/.test(method) && object?.type === "member_expression") {
          method = object.childForFieldName("property")?.text;
          object = object.childForFieldName("object");
        }
        if (object?.type !== "identifier" || !bound.has(object.text) || !method || INSTANCE_NOT_FUNCTIONS.has(method)) continue;
        const abi = bound.get(object.text);
        const callArgs = call!.childForFieldName("arguments")?.namedChildren.filter((c) => c && c.type !== "comment") ?? [];
        add({ functionName: method, ...(abi ? { abi } : {}), via: "instance", line: call!.startPosition.row + 1, ...(callArgs.some((c) => c?.type === "spread_element") ? {} : { argCount: callArgs.length }) });
      }
    }
  }
  return out.sort((a, b) => a.line - b.line || byOrdinal(a.functionName, b.functionName));
}

/** A path whose contracts stand in for the real ones: tests, mocks, scripts, vendored libraries. */
const SUPPORT_PATH = /(?:^|\/)(?:mocks?|test|tests|script|scripts|lib|node_modules|vendor)\/|\.[ts]\.sol$/i;

interface Member {
  file: string;
  className: string;
  line: number;
  isInterface: boolean;
  params: FunctionInfo["params"];
  bases: string[];
  support: boolean;
}

/**
 * The Solidity function a frontend names, one link per calling function and contract function.
 *
 * The functions of that name are the candidates; those declared in a test, a mock or a script drop out when a
 * production one stays, and an interface's declaration when a contract implementing it declares the function too.
 * The ABI's name narrows them to the contract it spells: `clubAbi` is `Club` (exact), then a contract
 * ending in the name, then one starting with it; the function that contract answers to (its own, else a base's)
 * is the symbol linker's member lookup (`DispatchRun.members`), never a walk of this plugin's. One candidate left links
 * INFERRED; several link AMBIGUOUS, each, never a pick. A call's argument count picks among a contract's overloads by
 * the linker's fit.
 */
export class JsContractCallResolver implements DispatchResolver {
  readonly id = "contract-call";
  readonly languages: Language[] = ["typescript", "javascript", "solidity"];
  readonly priority = 36;

  resolve(analyses: FileAnalysis[], run?: DispatchRun): SymbolLink[] {
    const callers = analyses.filter((a) => a.language !== "solidity" && a.contractCalls?.length);
    if (callers.length === 0) return [];
    const lookup = run?.members;
    if (!lookup) return [];
    const classes = new Map<string, Array<{ file: string; cls: FileAnalysis["classes"][number] }>>();
    const byFunction = new Map<string, Member[]>();
    const memberOf = (file: string, cls: FileAnalysis["classes"][number], m: FunctionInfo): Member => ({
      file,
      className: cls.name,
      line: m.line,
      params: m.params,
      isInterface: cls.kind === "interface",
      bases: [...(cls.extends ? [cls.extends] : []), ...cls.implements],
      support: SUPPORT_PATH.test(file) || isTestFile(file, "solidity"),
    });
    /** A function a frontend can name: not the constructor, not internal or private. */
    const callable = (className: string, m: FunctionInfo): boolean => m.name !== className && m.isExported !== false;
    for (const a of analyses) {
      if (a.language !== "solidity") continue;
      for (const cls of a.classes) {
        (classes.get(cls.name) ?? classes.set(cls.name, []).get(cls.name)!).push({ file: a.filePath, cls });
        for (const m of cls.methods) {
          if (!callable(cls.name, m)) continue;
          (byFunction.get(m.name) ?? byFunction.set(m.name, []).get(m.name)!).push(memberOf(a.filePath, cls, m));
        }
      }
    }
    if (byFunction.size === 0) return [];

    /** The members of the function a contract answers to (its own, else a base's), by the linker's lookup. */
    const answeredBy = (className: string, fn: string): Member[] => {
      const out: Member[] = [];
      for (const home of classes.get(className) ?? []) {
        for (const d of lookup.declared(className, home.file, fn)) {
          if (!callable(d.className, d.method)) continue;
          const holder = classes.get(d.className)?.find((c) => c.file === d.file);
          if (holder) out.push(memberOf(d.file, holder.cls, d.method));
        }
      }
      return out;
    };

    const links: SymbolLink[] = [];
    const seen = new Set<string>();
    const spanCache = new Map<FileAnalysis, SymbolSpan[]>();
    /** The contracts an ABI stem may name, per stem and test flag: the same for every site. */
    const namesCache = new Map<string, string[]>();
    for (const a of callers) {
      const test = isTestFile(a.filePath, a.language);
      const spans = spanCache.get(a) ?? spanCache.set(a, spansOf(a)).get(a)!;
      for (const site of a.contractCalls!) {
        const from = innermostAt(spans, site.line);
        let candidates = (byFunction.get(site.functionName) ?? []).filter((m) => test || !m.support);
        if (!from || candidates.length === 0) continue;
        // An interface's declaration stands only where no contract implementing it declares the function.
        candidates = candidates.filter((m) => !m.isInterface || !candidates.some((o) => !o.isInterface && o.bases.includes(m.className)));
        let confidence: "INFERRED" | "AMBIGUOUS" = "AMBIGUOUS";
        if (site.abi) {
          // The ABI names a contract: the one it spells, or none. An ABI of a contract outside the project (`erc20Abi`)
          // matches nothing and links nothing; a same-named function of a project contract is not what it calls.
          const stem = site.abi.replace(/(?:Abi|ABI|Contract|__factory)$/, "").replace(/^I(?=[A-Z])/, "").toLowerCase();
          const namesKey = `${test ? 1 : 0}\0${stem}`;
          let names = namesCache.get(namesKey);
          if (!names) {
            names = stem ? [...classes.keys()].filter((n) => classes.get(n)!.some((c) => c.cls.kind !== "interface" && (test || !SUPPORT_PATH.test(c.file)))) : [];
            namesCache.set(namesKey, names);
          }
          let narrowed: Member[] = [];
          for (const tier of [(n: string) => n.toLowerCase() === stem, (n: string) => n.toLowerCase().endsWith(stem), (n: string) => n.toLowerCase().startsWith(stem)]) {
            const named = names.filter(tier).flatMap((n) => answeredBy(n, site.functionName)).filter((m) => test || !m.support);
            narrowed = [...new Map(named.map((m) => [`${m.file}\0${m.line}`, m])).values()];
            if (narrowed.length > 0) break;
          }
          if (narrowed.length === 0) continue;
          candidates = narrowed;
          // By classes, not candidates: the overloads of one contract's function are one contract.
          if (new Set(candidates.map((m) => m.className)).size === 1) confidence = "INFERRED";
        }
        // Overloads of one contract's function: the call's argument count picks the declarations that accept that many.
        if (site.argCount !== undefined) {
          const perContract = new Map<string, Member[]>();
          for (const m of candidates) (perContract.get(`${m.file}\0${m.className}`) ?? perContract.set(`${m.file}\0${m.className}`, []).get(`${m.file}\0${m.className}`)!).push(m);
          candidates = [...perContract.values()].flatMap((group) => (group.length > 1 ? lookup.fitting(group, site.argCount!) : group));
        }
        // Without an ABI (a project wrapper, a hook's options) the name alone decides: never more than AMBIGUOUS.
        for (const m of candidates.slice(0, 8)) {
          const key = `${a.filePath}\0${from.symbol}\0${m.file}\0${m.className}\0${site.functionName}\0${m.line}`;
          if (seen.has(key)) continue;
          seen.add(key);
          links.push({
            sourceFile: a.filePath,
            sourceSymbol: from.symbol,
            sourceLine: site.line,
            callName: site.abi ? `${site.abi}.${site.functionName}` : site.functionName,
            targetFile: m.file,
            targetSymbol: `${m.className}.${site.functionName}`,
            targetLine: m.line,
            confidence,
          });
        }
      }
    }
    return links;
  }
}
