import type { Node } from "web-tree-sitter";

/**
 * `kickoff.call(this, match)` and `kickoff.apply(this, args)` run `kickoff`: the call row is named after the function
 * (`kickoff`, as `kickoff(match)` would be), the receiver is no argument (`call` skips its first one), and `apply`
 * hands its arguments as one list, so it states none. A call row, an argument count, an argument origin and a value-flow
 * `arg` fact all read the call through here, so the four agree on the name and the index.
 */

/** What a method named `call` is handed as data, never as the receiver of the function verb. */
const DATA_ARGUMENT: ReadonlySet<string> = new Set(["string", "template_string", "number", "true", "false", "regex"]);

/** A receiver chain of plain names: `kickoff`, `this.kickoff`, `Club.prototype.kickoff`, `club?.kickoff`. */
const CHAIN = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*$/;
/** Segments that make the chain another call's own plumbing: `Function.prototype.call.call(fn, …)`, `fn.bind.call`. */
const PLUMBING = /(?:^|\.)(?:call|apply|bind)(?:\.|$)/;
/**
 * Heads of a chain that is the runtime's or the browser's, never a function of the project: a method borrowed from a
 * built-in (`Array.prototype.slice.call(list)`, `Object.prototype.hasOwnProperty.call(map, key)`), `Math.max.apply`,
 * `console.log.apply(console, args)`. These keep their `.call` / `.apply` row.
 */
const LIBRARY_HEADS: ReadonlySet<string> = new Set([
  "Array", "Object", "Function", "String", "Number", "Boolean", "RegExp", "Date", "Error", "Promise", "Symbol", "Map",
  "Set", "WeakMap", "WeakSet", "BigInt", "Reflect", "Math", "JSON", "Intl", "Atomics", "Proxy",
  "console", "window", "document", "globalThis", "process", "Buffer", "navigator", "location",
]);

/** The function a `.call` / `.apply` call runs, and which verb spells it; null for any other call. */
export function verbCallee(call: Node): { target: Node; verb: "call" | "apply" } | null {
  if (call.type !== "call_expression") return null;
  const callee = call.childForFieldName("function");
  if (callee?.type !== "member_expression") return null;
  const verb = callee.childForFieldName("property")?.text;
  if (verb !== "call" && verb !== "apply") return null;
  const target = callee.childForFieldName("object");
  if (!target || target.text === "this" || target.text.length > 120 || !CHAIN.test(target.text) || PLUMBING.test(target.text)) return null;
  // A method that is merely named `call` or `apply` (`this.apply(roomId, userId)`, `multipart.apply({ … })`,
  // `rpc.call("kickoff", match)`) is the function verb only where the arguments are those of the verb: `call` is handed a
  // receiver (no string, number or template: those are a method's own data), `apply` a receiver and a list, or `this`,
  // `null` or `undefined` alone.
  const args = call.childForFieldName("arguments")?.namedChildren.filter((a): a is Node => !!a && a.type !== "comment") ?? [];
  const first = args[0];
  if (!first || first.type === "spread_element" || DATA_ARGUMENT.has(first.type)) return null;
  if (verb === "apply") {
    const anonymous = first.type === "this" || first.type === "null" || first.text === "undefined" || /^void\s+0$/.test(first.text);
    if (args.length > 2 || (args.length === 1 && !anonymous)) return null;
  }
  const head = target.text.split(/\??\./, 1)[0]!;
  if (LIBRARY_HEADS.has(head)) return null;
  return { target, verb };
}

/**
 * The arguments the called function receives: all of a plain call's, a `call`'s but the receiver, none of an `apply`'s
 * (null: its list is one value).
 */
export function receivedArguments(call: Node): Node[] | null {
  const args = call.childForFieldName("arguments")?.namedChildren.filter((a): a is Node => !!a && a.type !== "comment") ?? [];
  const through = verbCallee(call);
  if (!through) return args;
  return through.verb === "apply" ? null : args.slice(1);
}
