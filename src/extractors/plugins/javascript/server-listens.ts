import type { Node, Tree } from "web-tree-sitter";
import type { ServerListen } from "../../../types/analysis.js";

/**
 * The ports this file's HTTP servers listen on (`FileAnalysis.serverListens`):
 *   const app = express(); app.listen(4142)                 → { port: 4142 }
 *   const PITCH_PORT = 4142; app.listen(PITCH_PORT)          → { port: 4142 }
 *   http.createServer(app).listen({ port: 4142 })            → { port: 4142 }
 *   app.listen(process.env.PORT ?? 4142), app.listen(port)   → {} (open: the environment or a flag sets it)
 *
 * A receiver built by a server factory (express, fastify, Koa, `http.createServer`, `NestFactory.create`) is a
 * server. Any other receiver's `.listen` (an app imported from another file) counts too, as a literal port or an
 * open one; a TCP server (`net.createServer`) and a listener callback (`history.listen(fn)`) are no HTTP server.
 * Port 0, no argument, or a value read any other way than a literal or a file-level numeric constant is open.
 */
const LISTEN_RE = /\.listen\s*\(/;
const HTTP_FACTORY = /^(?:express|fastify|Fastify|polka|restify\.createServer|https?\.create(?:Secure)?Server|http2\.create(?:Secure)?Server|createSecureServer|NestFactory\.create(?:<[^>]*>)?|connect)$/;
const TCP_FACTORY = /^(?:net|tls|dgram)\.create(?:Server|Socket)$/;
const NET_IMPORT = /['"](?:node:)?(?:net|tls)['"]/;

type Kind = "http" | "tcp" | "other";

export function extractServerListens(tree: Tree, sourceText: string): ServerListen[] {
  if (!LISTEN_RE.test(sourceText)) return [];
  const bareCreateServer: Kind = NET_IMPORT.test(sourceText) ? "other" : "http";

  /** What a value builds: an HTTP server, a TCP server, or something else. */
  const kindOf = (node: Node | null | undefined): Kind => {
    if (!node) return "other";
    if (node.type === "await_expression" || node.type === "parenthesized_expression") return kindOf(node.namedChildren[0]);
    if (node.type === "new_expression") return node.childForFieldName("constructor")?.text === "Koa" ? "http" : "other";
    if (node.type !== "call_expression") return "other";
    const fn = node.childForFieldName("function")?.text.replace(/\s+/g, "") ?? "";
    if (fn === "createServer") return bareCreateServer;
    if (TCP_FACTORY.test(fn)) return "tcp";
    return HTTP_FACTORY.test(fn) ? "http" : "other";
  };

  const kinds = new Map<string, Kind>();
  const numbers = new Map<string, number>();
  for (const decl of tree.rootNode.descendantsOfType("variable_declarator")) {
    const name = decl.childForFieldName("name");
    const value = decl.childForFieldName("value");
    if (name?.type !== "identifier" || !value) continue;
    kinds.set(name.text, kindOf(value));
    // A file-level numeric constant (`const PITCH_PORT = 4142`); a value derived any other way stays open.
    const kw = decl.parent?.childForFieldName("kind")?.text ?? decl.parent?.firstChild?.text;
    if (kw === "const" && decl.parent?.parent?.type === "program" && value.type === "number") numbers.set(name.text, Number(value.text));
  }
  for (const asg of tree.rootNode.descendantsOfType("assignment_expression")) {
    const left = asg.childForFieldName("left");
    if (left?.type === "identifier" && kindOf(asg.childForFieldName("right")) !== "other") kinds.set(left.text, kindOf(asg.childForFieldName("right")));
  }

  /** A literal port, a file-level constant, or undefined (open). */
  const portOf = (node: Node | null | undefined): number | undefined => {
    let n: number | undefined;
    if (node?.type === "number") n = Number(node.text);
    else if (node?.type === "string" && /^['"]\d+['"]$/.test(node.text)) n = Number(node.text.slice(1, -1));
    else if (node?.type === "identifier") n = numbers.get(node.text);
    else if (node?.type === "object") {
      for (const pair of node.namedChildren) {
        if (pair.type === "pair" && pair.childForFieldName("key")?.text.replace(/^['"]|['"]$/g, "") === "port") return portOf(pair.childForFieldName("value"));
      }
    }
    return n !== undefined && Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
  };

  const out: ServerListen[] = [];
  for (const call of tree.rootNode.descendantsOfType("call_expression")) {
    const fn = call.childForFieldName("function");
    if (fn?.type !== "member_expression" || fn.childForFieldName("property")?.text !== "listen") continue;
    const receiver = fn.childForFieldName("object");
    const kind = receiver?.type === "identifier" ? (kinds.get(receiver.text) ?? "other") : kindOf(receiver);
    if (kind === "tcp") continue;
    const first = call.childForFieldName("arguments")?.namedChildren[0];
    // A listener callback (`history.listen(fn)`, `emitter.listen("event", fn)`) is no server; a server given only
    // a callback listens on a port the system picks.
    if (kind === "other" && (!first || /^(?:arrow_function|function_expression|function)$/.test(first.type) || (first.type === "string" && portOf(first) === undefined))) continue;
    const port = portOf(first);
    out.push({ line: call.startPosition.row + 1, ...(port !== undefined ? { port } : {}) });
  }
  return out;
}
