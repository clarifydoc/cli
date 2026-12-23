import type {
  CallBaseRef,
  CallOrigin,
  DataSourceInfo,
  DeploymentModel,
  FileAnalysis,
  HttpClientRegistration,
  ProxyRule,
  ServiceAddress,
} from "../types/analysis.js";
import { serviceForLoopbackPort, serviceOfHost } from "./external-services.js";
import type { ImportIndex } from "../types/project.js";
import type { ProjectConfigValue } from "./config-values.js";
import { manifestFor, serviceConfigFor } from "../extractors/registry.js";
import { isLoopbackHost, isPrivateNetworkHost, parseAddress, urlValue } from "./url-values.js";
import { resolveHost } from "./service-addresses.js";
import { qualifiedClientFiles, rebasedClients } from "./http-client-bases.js";

type ApiCall = DataSourceInfo & { filePath: string };
type Evidence = CallOrigin["evidence"][number];

/**
 * Where each outbound call goes — the service it reaches, followed through
 * the facts that state it:
 *
 *   call → base reference   an absolute URL's host; the client the call is
 *                           made through (a typed or named .NET client, an
 *                           axios instance) and the base its registration
 *                           sets; or a base expression the language plugin
 *                           reads (`process.env.ORDERS_URL`, `_config["…"]`)
 *        → values           the deployment env of the service running the
 *                           caller's project (compose/k8s), the project's own
 *                           configuration files (test profiles never), and
 *                           only when neither says anything, the code's
 *                           fallback literal
 *        → host → project   through the service address book.
 *
 * A project is named only when every value that resolves names the same one;
 * values naming two projects decide nothing (AMBIGUOUS). A host no project
 * answers to is `external`; a private network address a client's base spells
 * out (`192.168.1.20`) is not when its port names a project, or is one a server
 * here listens on (then it stays unnamed).
 *
 * Then forwarding: a request arriving at a project that declares a matching
 * rule — a frontend's dev proxy (for a call that states no base and so goes
 * to its own server), a gateway route (for a call whose origin is the
 * gateway) — goes on to the rule's target, its path rewritten, and the
 * origin names the project behind it. A rule whose target is not one of this
 * analysis's services changes nothing. Once the base is known the call's target is made
 * whole — the origin stripped, the base's path prefixed — and `baseExpr` is
 * dropped, so the linker reads a complete path and joins it against the
 * routes of that project only.
 *
 * Language-agnostic: language knowledge arrives as plugin facts
 * (`baseRef`, `httpClientRegistrations`) and through `serviceConfigFor`.
 * Mutates the aggregated rows; returns how many calls got an origin.
 *
 * Reference: the caller's own server (`own-server`: external, no host, nothing further), then an absolute or
 * loopback URL, then a client registration, then the plugin's `baseRefOf` of `baseExpr`; a hole host (`http://${IP}:5000`) is read by its port only, INFERRED. Values: the caller's
 * deployment `DeployedService.urlEnv`, then config; the code's fallback (`CallBaseRef.fallback`) only when
 * neither states one. Host: through the address book. One project from every value is EXTRACTED; two are
 * AMBIGUOUS, none chosen; none is `external` — except a base valued only by the code's fallback literal whose
 * host no address, deployment or `listen` URL names and no third party owns, which keeps the unresolved base
 * (INFERRED; a known third-party host, `CallOrigin.service`, still marks it external). A call also rebases its
 * target and drops `baseExpr` once the base is known. Then forwarding: the project a request arrives at applies
 * its longest matching `ProxyRule` (dev proxy, gateway), up to four hops; a rule whose target is no service here
 * changes nothing. A key a config file says variables override (`ConfigEntry.envNames`) is kept even with no URL
 * value, so `envNamesOf` reads the caller's names; a project registers under `ConfigEntry.serviceName` and a
 * `service` base ref resolves through it.
 */
export function resolveCallOrigins(input: {
  calls: ApiCall[];
  analyses: readonly FileAnalysis[];
  importIndex: ImportIndex;
  deployment: DeploymentModel | undefined;
  config: ReadonlyMap<string, readonly ProjectConfigValue[]>;
  addresses: readonly ServiceAddress[];
  /** Forwarding rules, each with the project requests arrive at. */
  proxyRules?: ReadonlyArray<ProxyRule & { project: string }>;
}): number {
  const { calls, analyses, importIndex, deployment, config, addresses } = input;
  const byFile = new Map(analyses.map((a) => [a.filePath, a]));
  const rulesByProject = new Map<string, ProxyRule[]>();
  for (const r of input.proxyRules ?? []) (rulesByProject.get(r.project) ?? rulesByProject.set(r.project, []).get(r.project)!).push(r);

  const listenPorts = closedListenPorts(analyses, importIndex);
  const allRules = input.proxyRules ?? [];

  type Based = HttpClientRegistration & { base: CallBaseRef };
  const projectRegs = new Map<string, Array<{ reg: Based; file: string; project: string }>>();
  const fileRegs = new Map<string, Based[]>();
  for (const a of analyses) {
    for (const reg of a.httpClientRegistrations ?? []) {
      // A registration that states no base (a proxy built from a computed URL) places nothing.
      if (!reg.base) continue;
      const based = reg as Based;
      if (reg.scope === "file") (fileRegs.get(a.filePath) ?? fileRegs.set(a.filePath, []).get(a.filePath)!).push(based);
      else (projectRegs.get(reg.client) ?? projectRegs.set(reg.client, []).get(reg.client)!).push({ reg: based, file: a.filePath, project: a.projectId });
    }
  }

  const qualified = qualifiedClientFiles(analyses);
  const rebased = rebasedClients(analyses);
  /** The registration a call's client names — one base, or none. */
  const registrationOf = (call: ApiCall, project: string): { base: CallBaseRef; evidence: Evidence } | null => {
    if (call.baseRef?.kind === "client") {
      const all = projectRegs.get(call.baseRef.key) ?? [];
      const own = all.filter((r) => r.project === project);
      const pool = own.length ? own : all;
      const bases = new Set(pool.map((r) => JSON.stringify(r.reg.base)));
      if (bases.size !== 1) return null;
      const r = pool[0]!;
      return { base: r.reg.base, evidence: { step: "client", detail: call.baseRef.key, file: r.file, line: r.reg.line } };
    }
    if (!call.client) return null;
    let file = call.filePath;
    let regs = (fileRegs.get(file) ?? []).filter((r) => r.client === call.client);
    const declaring = regs.length === 0 ? qualified(file, call.client) : null;
    if (declaring) {
      regs = (fileRegs.get(declaring) ?? []).filter((r) => r.client === call.client);
      file = declaring;
    } else if (regs.length === 0) {
      const from = importIndex.localFor(call.filePath, call.client);
      if (!from) return null;
      const theirs = fileRegs.get(from) ?? [];
      // Imported under another name: the source file's one client is the one it exports.
      regs = theirs.filter((r) => r.client === call.client);
      if (regs.length === 0 && theirs.length === 1) regs = theirs;
      file = from;
    }
    if (regs.length !== 1 || rebased(file, regs[0]!.client)) return null;
    return { base: regs[0]!.base, evidence: { step: "client", detail: call.client, file, line: regs[0]!.line } };
  };

  /**
   * The reference a call's base comes from, first stated fact wins: the URL
   * itself (absolute, or a loopback origin `finalizeApiTargets` recorded),
   * then the client it is made through, then a base expression. `assumed`:
   * the host was never stated (`http://${IP}:5000`) and only the port is read.
   */
  const referenceOf = (call: ApiCall, a: FileAnalysis): { ref: CallBaseRef; evidence: Evidence[]; assumed?: true } | null => {
    const abs = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)/i.exec(call.target ?? "");
    if (abs) return { ref: { kind: "literal", key: abs[1]! }, evidence: [] };
    if (call.baseRef?.kind === "literal") return { ref: call.baseRef, evidence: [] };
    const reg = registrationOf(call, a.projectId);
    if (reg) return { ref: reg.base, evidence: [reg.evidence] };
    if (call.baseRef && call.baseRef.kind !== "client") return { ref: call.baseRef, evidence: [] };
    const hole = /^[a-z][a-z0-9+.-]*:\/\/[^/]*\$\{[^/]*?:(\d{1,5})$/i.exec(call.baseExpr ?? "");
    if (hole) {
      return {
        ref: { kind: "literal", key: `http://localhost:${hole[1]}` },
        evidence: [{ step: "literal", detail: `${call.baseExpr}: host not stated, port ${hole[1]} read as a server on this machine` }],
        assumed: true,
      };
    }
    if (call.baseExpr) {
      const ref = serviceConfigFor(a.language)?.baseRefOf?.(call.baseExpr);
      if (ref) return { ref, evidence: [] };
    }
    if (call.baseEnv) return { ref: { kind: "env", key: call.baseEnv }, evidence: [] };
    return null;
  };

  const sameKey = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  /**
   * The environment variables that set a reference: its own name for an env
   * ref; for a config key, what the language derives by convention and what
   * the project's own config entries for that key name (`ConfigEntry.envNames`).
   */
  const envNamesOf = (ref: CallBaseRef, project: string, language: string): string[] => {
    if (ref.kind === "env") return [ref.key];
    if (ref.kind !== "config") return [];
    const names = new Set(serviceConfigFor(language)?.envNamesFor?.(ref.key) ?? []);
    for (const c of config.get(project) ?? []) {
      if (!c.test && !c.listen && !c.env && c.envNames && sameKey(c.key, ref.key)) for (const n of c.envNames) names.add(n);
    }
    return [...names];
  };

  /** Every value stated for the reference, as seen from the caller's project. */
  const valuesOf = (ref: CallBaseRef, project: string, language: string): Array<{ value: string; evidence: Evidence; fallback?: true }> => {
    if (ref.kind === "literal") return [{ value: ref.key, evidence: { step: "literal", detail: ref.key } }];
    if (ref.kind === "service") return [{ value: `http://${ref.key}`, evidence: { step: "service", detail: ref.key } }];
    if (ref.kind === "client") return [];
    const envNames = envNamesOf(ref, project, language);
    const out: Array<{ value: string; evidence: Evidence }> = [];
    for (const s of deployment?.services ?? []) {
      if (s.project !== project) continue;
      for (const [k, v] of Object.entries(s.urlEnv ?? {})) {
        if (envNames.some((n) => sameKey(n, k))) out.push({ value: v, evidence: { step: "env", detail: `${k}=${v}`, file: s.composeFile } });
      }
    }
    for (const c of config.get(project) ?? []) {
      if (c.test || c.listen || !c.value) continue;
      const hit = c.env ? envNames.some((n) => sameKey(n, c.key)) : ref.kind === "config" && sameKey(c.key, ref.key);
      if (hit) out.push({ value: c.value, evidence: { step: c.env ? "env" : "config", detail: `${c.key}=${c.value}`, file: c.file, ...(c.line ? { line: c.line } : {}) } });
    }
    if (out.length === 0 && ref.fallback) {
      const v = urlValue(ref.fallback);
      if (v) return [{ value: v, evidence: { step: "fallback", detail: v }, fallback: true }];
    }
    return out;
  };

  /** The origin a call's own base states, or null when it states none. */
  const stated = (call: ApiCall, a: FileAnalysis): CallOrigin | null => {
    // The caller's own server answers: no service of the analysis, and no other system either.
    if (call.baseRef?.kind === "own-server") return { baseRef: call.baseRef, external: true, confidence: "EXTRACTED", evidence: [] };
    const found = referenceOf(call, a);
    if (!found) return null;
    const values = valuesOf(found.ref, a.projectId, a.language);
    if (values.length === 0) {
      // Stated, but not valued here: keep what would value it, for a
      // deployment this analysis does not hold.
      const envNames = envNamesOf(found.ref, a.projectId, a.language);
      return { baseRef: found.ref, ...(envNames.length ? { envNames } : {}), confidence: "INFERRED", evidence: found.evidence };
    }

    const evidence: Evidence[] = [...found.evidence];
    const projects = new Map<string, { host: string; path: string; via: ServiceAddress }>();
    const outside: Array<{ host: string; origin: string; path: string }> = [];
    /** Hosts several projects answer to: they name none, and veto the rest. */
    let shared = false;
    let unknownLoopback: string | undefined;
    /** A private address the code spells out: a machine nearby, known by its port at most. */
    let nearby: { host: string; path: string } | undefined;
    const spelled = found.ref.kind === "literal" && !!call.target?.startsWith("/");
    for (const v of values) {
      evidence.push(v.evidence);
      const addr = parseAddress(v.value);
      if (!addr) continue;
      const hostLabel = isLoopbackHost(addr.host) ? `localhost:${addr.port ?? ""}` : addr.host;
      let r = resolveHost(addresses, addr.host, addr.port);
      if (r.kind === "unknown" && spelled && !isLoopbackHost(addr.host) && isPrivateNetworkHost(addr.host)) {
        // `http://192.168.1.20:3000`, a client's base while the server runs on a machine of the same network: the port says which.
        // A port no server here listens on, or listen ports this analysis cannot close, leave it another system's.
        const local = resolveHost(addresses, "localhost", addr.port);
        if (local.kind !== "unknown" || (addr.port !== undefined && listenPorts?.has(addr.port))) {
          nearby = { host: `${addr.host}:${addr.port ?? ""}`, path: addr.path };
          r = local;
          if (r.kind === "unknown") continue;
        }
      }
      if (r.kind === "project") {
        const prev = projects.get(r.project);
        // A service name reads better than `localhost:5102` for the same project.
        if (!prev || (prev.host.startsWith("localhost:") && !hostLabel.startsWith("localhost:"))) {
          projects.set(r.project, { host: hostLabel, path: addr.path, via: r.via });
        }
      } else if (r.kind === "unknown" && !isLoopbackHost(addr.host)) {
        const origin = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)/i.exec(v.value)?.[1] ?? `http://${addr.host}`;
        outside.push({ host: addr.host, origin, path: addr.path });
      } else if (r.kind === "unknown" && serviceForLoopbackPort(addr.port)) {
        // A vendor's server on its default port that no project here listens on (a local Ollama).
        outside.push({ host: hostLabel, origin: `http://${hostLabel}`, path: addr.path });
      } else if (r.kind === "unknown" && addr.port !== undefined && listenPorts && !listenPorts.has(addr.port) &&
        !(call.target && matchProxyRule(allRules, rebase(call.target, addr.path)))) {
        // A port no server here listens on, that no address maps and no proxy forwards: another service's.
        outside.push({ host: hostLabel, origin: `http://${hostLabel}`, path: addr.path });
      } else if (r.kind === "unknown") {
        unknownLoopback ??= hostLabel;
      } else {
        shared = true;
      }
    }

    const allFallback = values.every((v) => v.fallback);
    if (projects.size === 1 && !shared) {
      const [project, hit] = [...projects][0]!;
      evidence.push({ step: "address", detail: `${hit.host} → ${project} (${hit.via.source})`, file: hit.via.file });
      const clean = outside.length === 0 && !unknownLoopback;
      // A URL nobody could read stays unread: where it goes is known, which path is not.
      if (call.target) call.target = rebase(call.target, hit.path);
      if (call.targetAlternatives) call.targetAlternatives = call.targetAlternatives.map((t) => rebase(t, hit.path));
      delete call.baseExpr;
      return { baseRef: found.ref, host: hit.host, project, confidence: clean && !allFallback && !found.assumed && !nearby ? "EXTRACTED" : "INFERRED", evidence };
    }
    if (projects.size > 1 || shared) return { baseRef: found.ref, confidence: "AMBIGUOUS", evidence };
    // A discovery name no project here registers under: a service elsewhere, never a third party.
    if (found.ref.kind === "service") return { baseRef: found.ref, host: found.ref.key.toLowerCase(), confidence: "INFERRED", evidence };
    // A fallback literal is the code's own guess, not evidence of another system: with the variable unvalued, a host no
    // address, deployment or `listen` names and no third party owns keeps the unresolved base (the candidate stays in the evidence).
    if (allFallback && outside.length > 0 && outside.every((o) => !serviceOfHost(o.host))) {
      const envNames = envNamesOf(found.ref, a.projectId, a.language);
      return { baseRef: found.ref, ...(envNames.length ? { envNames } : {}), confidence: "INFERRED", evidence };
    }
    if (outside.length > 0) {
      const hit = outside[0]!;
      // Another system's URL: whole and absolute, so it never joins a route here.
      if (call.target && !/^[a-z][a-z0-9+.-]*:\/\//i.test(call.target)) {
        call.target = hit.origin + rebase(call.target, hit.path);
        delete call.baseExpr;
      }
      return { baseRef: found.ref, host: hit.host, external: true, confidence: allFallback ? "INFERRED" : "EXTRACTED", evidence };
    }
    if (nearby) {
      // Not a system of its own, and not named: the path is whole, the routes here stay candidates.
      call.target = rebase(call.target!, nearby.path);
      delete call.baseExpr;
      return { baseRef: found.ref, host: nearby.host, confidence: "INFERRED", evidence };
    }
    return { baseRef: found.ref, ...(unknownLoopback ? { host: unknownLoopback } : {}), confidence: "INFERRED", evidence };
  };

  /**
   * A call that states no base at all (`fetch("/api/orders")`, a client whose
   * base is only a path) goes to the server that served its own page — its
   * own project, which is where a dev proxy forwards it from.
   */
  const sameOrigin = (call: ApiCall): boolean =>
    call.baseExpr === undefined && call.baseEnv === undefined && call.baseRef === undefined &&
    !!call.target && call.target.startsWith("/");

  let resolved = 0;
  for (const call of calls) {
    if (call.kind !== "api-call") continue;
    const a = byFile.get(call.filePath);
    if (!a) continue;
    let origin = stated(call, a);
    // Forwarding: a request arriving at a project with a matching rule (a dev
    // proxy, a gateway route) goes on to the rule's target, rewritten. Up to a
    // few hops — frontend dev proxy → gateway → service.
    let arrival = origin ? (origin.confidence !== "AMBIGUOUS" ? origin.project : undefined) : sameOrigin(call) ? a.projectId : undefined;
    for (let hop = 0; hop < 4 && arrival !== undefined && call.target?.startsWith("/"); hop++) {
      const rule = matchProxyRule(rulesByProject.get(arrival) ?? [], call.target);
      if (!rule) break;
      const addr = parseAddress(rule.target);
      const r = addr ? resolveHost(addresses, addr.host, addr.port) : { kind: "unknown" as const };
      const forward = (t: string) => forwardPath(rule, t, addr?.path ?? "");
      const proxyStep: Evidence = {
        step: "proxy",
        detail: `${rule.pathPrefix || "/"} → ${rule.target}${rule.rewriteTo !== undefined ? ` as ${rule.rewriteTo || "/"}` : ""} (${rule.via})`,
        file: rule.file,
        ...(rule.line ? { line: rule.line } : {}),
      };
      // A server on this machine that no project here answers to: some other
      // repository's, perhaps. The call stays as it was; the origin keeps where
      // the request goes and the path it takes there.
      if (r.kind === "unknown" && addr && isLoopbackHost(addr.host) && !origin) {
        origin = {
          baseRef: { kind: "literal", key: rule.target },
          host: `localhost:${addr.port ?? ""}`,
          path: forward(call.target),
          confidence: "INFERRED",
          evidence: [proxyStep],
        };
        break;
      }
      // A rule pointing outside this analysis (a staging host) says nothing
      // about which of its services serves the path: the call stays as it was.
      if (r.kind !== "project" || !addr || r.project === arrival) break;
      call.target = forward(call.target);
      if (call.targetAlternatives) call.targetAlternatives = call.targetAlternatives.map(forward);
      const hostLabel = isLoopbackHost(addr.host) ? `localhost:${addr.port ?? ""}` : addr.host;
      origin = {
        baseRef: origin?.baseRef ?? { kind: "literal", key: rule.target },
        host: hostLabel,
        project: r.project,
        confidence: origin?.confidence === "INFERRED" ? "INFERRED" : "EXTRACTED",
        evidence: [
          ...(origin?.evidence ?? []),
          proxyStep,
          { step: "address", detail: `${hostLabel} → ${r.project} (${r.via.source})`, file: r.via.file },
        ],
      };
      arrival = r.project;
    }
    if (!origin) continue;
    if (origin.external && origin.host) {
      const service = serviceOfHost(origin.host);
      if (service) origin.service = service;
    }
    call.origin = origin;
    resolved++;
  }
  return resolved;
}

/** The path part of a call target: the query string and fragment dropped (a `#{…}` hole is no fragment). */
function pathOf(target: string): string {
  return target.split(/\?|#(?!\{)/)[0]!;
}

/** Whether `path` is `prefix` or lies beneath it; an empty prefix matches everything. */
function prefixMatches(prefix: string, path: string): boolean {
  return prefix === "" || path === prefix || path.startsWith(prefix + "/");
}

/**
 * The path a request takes once `rule` forwards it to a base carrying
 * `basePath`: the rule's prefix replaced by its rewrite. A target the rule
 * does not cover is returned as is. Exported for callers that forward
 * across analyses with the same semantics.
 */
export function forwardPath(rule: ProxyRule, target: string, basePath: string): string {
  if (!target.startsWith("/") || !prefixMatches(rule.pathPrefix, pathOf(target))) return target;
  return rebase((rule.rewriteTo ?? rule.pathPrefix) + target.slice(rule.pathPrefix.length), basePath);
}

/** The rule with the longest prefix the path falls under. Exported for callers that join analyses. */
export function matchProxyRule(rules: ReadonlyArray<ProxyRule>, target: string): ProxyRule | undefined {
  const path = pathOf(target);
  let best: ProxyRule | undefined;
  for (const r of rules) {
    if (prefixMatches(r.pathPrefix, path) && (!best || r.pathPrefix.length > best.pathPrefix.length)) best = r;
  }
  return best;
}

/** `target` with any origin stripped and `basePath` in front (once). */
/**
 * The ports the project's routes are served on, when every project with an API route says: each of its route files
 * is in a language that states its servers (`statesServerListens`), every server listens on a literal port, and every
 * route file is a server's file or one it imports, directly or through others. Null when any server's port is open
 * (the environment, a flag), or a route file no server reaches (a file-routed framework, a serverless handler, a
 * router loaded by a computed path) — that route may be served on any port.
 */
function closedListenPorts(analyses: readonly FileAnalysis[], importIndex: ImportIndex): Set<number> | null {
  const routeFiles: FileAnalysis[] = [];
  for (const a of analyses) {
    if (!a.routes?.some((r) => r.kind === "api")) continue;
    if (!manifestFor(a.language as Parameters<typeof manifestFor>[0])?.statesServerListens) return null;
    routeFiles.push(a);
  }
  if (routeFiles.length === 0) return null;
  const byFile = new Map(analyses.map((a) => [a.filePath, a]));
  const ports = new Set<number>();
  const reached = new Set<string>();
  const queue: string[] = [];
  for (const a of analyses) {
    if (!a.serverListens?.length) continue;
    for (const l of a.serverListens) {
      if (l.port === undefined) return null;
      ports.add(l.port);
    }
    reached.add(a.filePath);
    queue.push(a.filePath);
  }
  while (queue.length > 0) {
    const file = queue.pop()!;
    for (const imp of byFile.get(file)?.imports ?? []) {
      const to = importIndex.fileForSource?.(file, imp.source);
      if (to && !reached.has(to)) {
        reached.add(to);
        queue.push(to);
      }
    }
  }
  return routeFiles.every((a) => reached.has(a.filePath)) ? ports : null;
}

function rebase(target: string, basePath: string): string {
  let t = target.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
  if (!t.startsWith("/")) t = "/" + t;
  if (basePath && t !== basePath && !t.startsWith(basePath + "/")) t = basePath + (t === "/" ? "" : t);
  return t;
}
