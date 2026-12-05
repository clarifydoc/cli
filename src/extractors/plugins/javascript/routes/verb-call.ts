import type { Node } from "web-tree-sitter";
import type { RouteInfo } from "../../../../types/analysis.js";
import { applyRouterLevelGuards, unprovenRegistrations, visitExpressRoute } from "./express.js";
import { clientShapedReceiver, isClaimedRoute, isPluginInstanceCall, isServerRouteDef, registrationsOf, routeReaderRan, serverRouterReceivers } from "./verb-shapes.js";

/** What a call of an HTTP verb (`x.get("/p", ...)`) is: a route it registers, a request it sends, or not told. */
export type VerbCallKind = "route" | "request" | "unknown";

/**
 * The one question the route reader and the data-source reader both ask of `x.get(...)`, `x.post(...)`. A route when the
 * route reader kept it as a registration, when the receiver is a server router or app (a known object, a `*Router`, a
 * binding this file makes a router), when a handler is passed, or when the receiver is the server instance a plugin
 * function is handed; a request when the receiver shows the shape of a client (built in place by `axios.create`, or a
 * project import in a file that imports no server framework) and a payload ends the arguments; otherwise unknown.
 */
export function classifyVerbCall(call: Node): VerbCallKind {
  // A caller that asks before the route reader ran over this tree gets the same answer: the registrations are read here.
  if (!routeReaderRan(call.tree)) readRegistrations(call);
  if (isClaimedRoute(call)) return "route";
  const fn = call.childForFieldName("function");
  if (fn && (isServerRouteDef(fn, call, serverRouterReceivers(call.tree)) || isPluginInstanceCall(fn, call))) return "route";
  if (fn?.type === "member_expression" && clientShapedReceiver(fn.childForFieldName("object"), call)) return "request";
  return "unknown";
}

/** Reads the route registrations of the call's tree into the table the route reader keeps (the routes themselves are dropped). */
function readRegistrations(call: Node): void {
  const root = call.tree.rootNode;
  const routes: RouteInfo[] = [];
  const walk = (node: Node): void => {
    visitExpressRoute(node, routes);
    for (const child of node.children) walk(child);
  };
  const table = registrationsOf(call.tree);
  walk(root);
  const unproven = unprovenRegistrations(routes, root.text);
  applyRouterLevelGuards(root, routes, root.text);
  // The route reader skips this file: a registration stands only on a receiver proven a router, as a client's call shares its shape.
  for (const id of unproven) table.delete(id);
}
