import { trimTrailingSlashes } from "../extractors/plugins/shared/path-utils.js";

/**
 * Configuration and environment values that are addresses — the only values
 * the call-origin pass keeps from config files and deployment manifests.
 * Everything else (connection strings, keys, flags) is dropped unread, and an
 * address loses any `user:password@` it carries, so no secret reaches an
 * artifact through this path.
 */

/** `http://user:pw@orders:8080/x` → `http://orders:8080/x`; `orders:8080` stays; null for a non-address or a template. */
export function urlValue(raw: string): string | null {
  const v = raw.trim();
  if (!v || /\s/.test(v) || v.includes("${") || v.includes("{{")) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/?#]+)([\s\S]*)$/i.exec(v);
  if (scheme) return `${scheme[1]!.toLowerCase()}://${scheme[2]}${scheme[3]}`;
  return /^[a-z0-9.-]+:\d{1,5}(?:\/\S*)?$/i.test(v) ? v : null;
}

/** The parts of a service address, as `parseAddress` splits them. */
export interface ParsedAddress {
  /** Lowercased host. */
  host: string;
  port?: number;
  /** Path the base carries (`/inventory`), no trailing slash; "" for none. */
  path: string;
  scheme?: string;
}

/** Host, port and path of an address `urlValue` kept. */
export function parseAddress(url: string): ParsedAddress | null {
  // A host that is itself a runtime value (`https://${host}/x`) names none.
  if (/^[a-z][a-z0-9+.-]*:\/\/[{$]/i.test(url.trim())) return null;
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\[[^\]]+\]|[^/:?#{$]+)(?::(\d{1,5}))?([^?#]*)/i.exec(url.trim());
  if (!m || !m[2]) return null;
  const scheme = m[1]?.toLowerCase();
  const port = m[3] ? Number(m[3]) : scheme === "http" ? 80 : scheme === "https" ? 443 : undefined;
  return {
    host: m[2].toLowerCase(),
    ...(port !== undefined ? { port } : {}),
    path: trimTrailingSlashes(m[4] ?? ""),
    ...(scheme ? { scheme } : {}),
  };
}

/** Hosts of a URL that are the developer's own machine, as pattern text; `10.0.2.2` is what the Android emulator calls the machine it runs on. */
export const LOCAL_MACHINE = String.raw`localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\]|10\.0\.2\.2`;
const LOOPBACK = new RegExp(String.raw`^(?:${LOCAL_MACHINE}|\+|\*)$`);
const PRIVATE_NETWORK = /^(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})$/;

/** An address of a private network (`192.168.1.20`): some machine nearby, which no name says. */
export function isPrivateNetworkHost(host: string): boolean {
  return PRIVATE_NETWORK.test(host);
}

/** The machine itself: `localhost`, `127.0.0.1`, the Android emulator's `10.0.2.2`, and Kestrel's `+`/`*` wildcards. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.test(host.toLowerCase());
}
