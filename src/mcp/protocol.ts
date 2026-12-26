/**
 * A dependency-free Model Context Protocol server.
 *
 * MCP is JSON-RPC 2.0 over newline-delimited JSON on stdin/stdout, so the whole
 * transport is a couple of hundred lines and needs no SDK — which matters here
 * because this module is bundled into the VS Code extension (see
 * VsCode/scripts/bundle-cli.mjs) and the analyzer keeps its dependency closure
 * deliberately small.
 *
 * Only the parts of the protocol this server uses are implemented: `initialize`,
 * `tools/list`, `tools/call`, `resources/list`, `resources/read` and `ping`.
 * Everything else answers with a well-formed "method not found".
 *
 * STDOUT IS THE WIRE. Nothing else may write to it while a server is serving —
 * `startMcpServer` redirects console output to stderr for exactly that reason.
 */

import { appendFileSync } from "fs";
import { validateArguments } from "./validate.js";
import { meantName, visibleJsonText, visibleName } from "../core/visible-text.js";
import { joinBrokenNames, type BrokenNames } from "./broken-names.js";
import { sanitizeOutput, takeClampNotes } from "./format.js";
import type { ToolCallRecord } from "./usage.js";
import { DEFAULT_ANSWER_TOKENS, bindCursors, fitAnswer, parseCursor, staleCursorNote } from "./paging.js";
import { cutText } from "../core/cut-text.js";

/** Protocol revisions we can speak, newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * What a tool handler returns. `isError` marks a *tool* failure (the call
 * succeeded at the protocol level but the tool could not do its job) — the spec
 * wants those reported in the result, not as a JSON-RPC error, so the model can
 * read the message and react.
 */
export interface ToolResult {
  text: string;
  isError?: boolean;
  /** The text holds the joiners `mdText` writes after `@` and `http`: they are ours and go out as they are. */
  mentionGuards?: boolean;
}

/**
 * The arguments with every name as the analysis holds it: an answer shows a hidden character as `\u{…}`, and the agent
 * passes the name back that way. A `query` stays as written, since the escape may be the source text searched for, and
 * so does an object, which holds file contents.
 */
function meantArguments(args: Record<string, unknown>): Record<string, unknown> {
  const meant = (v: unknown): unknown => (typeof v === "string" ? meantName(v) : v);
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, k === "query" ? v : Array.isArray(v) ? v.map(meant) : meant(v)]));
}

/** What a handler may use besides its arguments. */
export interface ToolExtras {
  /**
   * Report progress on a long call — sent as `notifications/progress` when the
   * client asked for it (a `progressToken` in the request's `_meta`), a no-op
   * otherwise.
   */
  progress?(message: string, done?: number, total?: number): void;
}

export interface McpTool {
  name: string;
  /** Human-readable name for UIs that show one (`annotations.title`). */
  title?: string;
  description: string;
  /** JSON Schema for the tool's arguments. */
  inputSchema: Record<string, unknown>;
  /** Defaults to true; set false for tools that mutate state (running a scan). */
  readOnly?: boolean;
  /**
   * Ask a host that defers MCP tools behind a search to load this one's schema
   * up front (`_meta["anthropic/alwaysLoad"]`, honoured by Claude Code; others
   * ignore a `_meta` key they do not know).
   */
  alwaysLoad?: boolean;
  handler: (args: Record<string, unknown>, extras?: ToolExtras) => Promise<ToolResult> | ToolResult;
}

export interface McpResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: () => Promise<string> | string;
}

/**
 * A parameterized resource (`clarifydoc://file/{path}`): `read` gets the
 * template's variables, decoded, or returns null when they name nothing.
 */
export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
  read: (vars: Record<string, string>) => Promise<string | null> | string | null;
}

/** A workflow the user can pick in a client: a filled-in instruction for the model. */
export interface McpPrompt {
  name: string;
  title?: string;
  description: string;
  arguments: Array<{ name: string; description: string; required?: boolean }>;
  render: (args: Record<string, string>) => string;
}

export interface McpServerOptions {
  name: string;
  version: string;
  /** Shown to the model once, at connection time — how to use this server. */
  instructions?: string;
  tools: McpTool[];
  resources?: McpResource[];
  resourceTemplates?: McpResourceTemplate[];
  prompts?: McpPrompt[];
  /** Diagnostics sink. Never stdout. */
  log?: (message: string) => void;
  /** Applied to every text that leaves the server (answers, resources, prompts, tool descriptions); used to point away from tools this session does not list. */
  rewrite?: (text: string) => string;
  /** A line to end a tool's answer with (a freshness warning), or null for none. */
  annotate?: (tool: string) => Promise<string | null>;
  /** The names of the loaded analysis that hold a line break; an answer shows each on one line. */
  brokenNames?: () => BrokenNames | undefined;
  /** The revision of the analysis answers are read from, which page cursors are bound to; null when there is none. */
  revision?: () => Promise<string | null>;
  /** Cut longer answers at a line (default `CLARIFYDOC_MCP_MAX_TOKENS`, else 20000). A call's own `maxTokens` overrides it. */
  maxAnswerTokens?: number;
  /** Declare `listChanged` on tools and resources: the HTTP transport pushes the list_changed notifications after a refresh. */
  listChanged?: boolean;
}

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/** What an `initialize` answer is built from: the server's identity and which lists it will serve. */
export interface InitializeInfo {
  name: string;
  version: string;
  instructions?: string;
  listChanged: boolean;
  /** Whether `resources/*` has anything to serve. */
  resources: boolean;
  /** Whether `prompts/*` has anything to serve. */
  prompts: boolean;
  log: (message: string) => void;
}

/** The `initialize` answer and the protocol revision negotiated; shared by {@link McpServer} and {@link LazyMcpServer}, so the two cannot differ. */
export function initializeReply(params: Record<string, unknown>, info: InitializeInfo): { result: unknown; version: string } {
  const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
  // Echo the client's revision when we speak it; otherwise offer our newest
  // and let the client decide whether to continue (per the spec).
  const version =
    requested && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : LATEST_PROTOCOL_VERSION;
  const client = params.clientInfo as { name?: string; version?: string } | undefined;
  info.log(
    `initialize from ${client?.name ?? "unknown client"} ${client?.version ?? ""}`.trim() +
      ` (protocol ${requested ?? "unspecified"} -> ${version})`,
  );
  return {
    version,
    result: {
      protocolVersion: version,
      capabilities: {
        tools: { listChanged: info.listChanged },
        ...(info.resources ? { resources: { listChanged: info.listChanged, subscribe: false } } : {}),
        ...(info.prompts ? { prompts: { listChanged: false } } : {}),
      },
      serverInfo: { name: info.name, version: info.version },
      ...(info.instructions ? { instructions: info.instructions } : {}),
    },
  };
}

/** What a transport drives: {@link McpServer}, or {@link LazyMcpServer} until the first request that needs the tools. */
export type McpSession = Pick<McpServer, "handleMessage" | "setNotifier" | "usage">;

/**
 * A stdio session that answers `initialize`, `ping` and notifications itself and builds the real server (its tools, the store, the
 * analyzer behind them) on the first other request — so a host that starts the server and never asks a question loads none of it.
 * Every other message goes to the real server unchanged, so no answer differs; the `initialize` answer comes from the same
 * {@link initializeReply}.
 */
export class LazyMcpServer implements McpSession {
  private real: Promise<McpServer> | null = null;
  private notifier: ((message: Record<string, unknown>) => void) | null = null;
  private loaded: McpServer | null = null;

  constructor(
    private readonly info: InitializeInfo,
    private readonly load: () => Promise<McpServer>,
  ) {}

  usage(): readonly ToolCallRecord[] {
    return this.loaded?.usage() ?? [];
  }

  setNotifier(notify: ((message: Record<string, unknown>) => void) | null): void {
    this.notifier = notify;
    this.loaded?.setNotifier(notify);
  }

  async handleMessage(message: JsonRpcMessage): Promise<JsonRpcResponse | null> {
    const id = message.id === undefined || message.id === null ? null : (message.id as string | number);
    if (id !== null && message.method === "initialize") {
      const { result } = initializeReply((message.params ?? {}) as Record<string, unknown>, this.info);
      return { jsonrpc: "2.0", id, result };
    }
    if (id !== null && message.method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (id === null && !this.loaded && typeof message.method === "string") {
      this.info.log(`notification: ${message.method}`);
      return null;
    }
    try {
      this.real ??= this.load().then((server) => {
        this.loaded = server;
        server.setNotifier(this.notifier);
        return server;
      });
      return await (await this.real).handleMessage(message);
    } catch (e) {
      this.real = null;
      const msg = e instanceof Error ? e.message : String(e);
      this.info.log(`error handling ${String(message.method)}: ${msg}`);
      return id === null ? null : rpcFailure(id, INTERNAL_ERROR, msg);
    }
  }
}

export class McpServer {
  private readonly tools = new Map<string, McpTool>();
  private readonly resources = new Map<string, McpResource>();
  private readonly templates: McpResourceTemplate[];
  private readonly prompts = new Map<string, McpPrompt>();
  private readonly log: (message: string) => void;
  /** Set once the client's `initialize` has been answered. */
  private negotiatedVersion: string | null = null;
  /** Writes a notification to the client (the transport sets it). */
  private notifier: ((message: Record<string, unknown>) => void) | null = null;
  /** Every tool call of this session, in order. */
  private readonly calls: ToolCallRecord[] = [];

  constructor(private readonly options: McpServerOptions) {
    for (const tool of options.tools) this.tools.set(tool.name, tool);
    for (const resource of options.resources ?? []) this.resources.set(resource.uri, resource);
    this.templates = options.resourceTemplates ?? [];
    for (const prompt of options.prompts ?? []) this.prompts.set(prompt.name, prompt);
    this.log = options.log ?? (() => {});
  }

  /** The tool calls of this session so far, in order. */
  usage(): readonly ToolCallRecord[] {
    return this.calls;
  }

  /** How notifications reach the client; a transport without them leaves it unset. */
  setNotifier(notify: ((message: Record<string, unknown>) => void) | null): void {
    this.notifier = notify;
  }

  /** Negotiated protocol revision (null until `initialize`). */
  get protocolVersion(): string | null {
    return this.negotiatedVersion;
  }

  /**
   * Handle one parsed message. Returns the response to write, or null for
   * notifications (which carry no id and get no reply).
   */
  async handleMessage(message: JsonRpcMessage): Promise<JsonRpcResponse | null> {
    const isNotification = message.id === undefined || message.id === null;
    const id = isNotification ? null : (message.id as string | number);

    if (typeof message.method !== "string") {
      // A response to something we sent (we send no requests) — ignore.
      if (message.result !== undefined || message.error !== undefined) return null;
      return isNotification ? null : rpcFailure(id, INVALID_REQUEST, "Missing method");
    }

    if (isNotification) {
      this.log(`notification: ${message.method}`);
      return null;
    }

    try {
      const result = await this.dispatch(message.method, message.params ?? {});
      return { jsonrpc: "2.0", id, result };
    } catch (e) {
      const rpc = e as RpcError;
      if (rpc?.rpcCode) return rpcFailure(id, rpc.rpcCode, rpc.message, rpc.data);
      const msg = e instanceof Error ? e.message : String(e);
      this.log(`error handling ${message.method}: ${msg}`);
      return rpcFailure(id, INTERNAL_ERROR, msg);
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "ping":
        return {};
      case "tools/list":
        return { tools: [...this.tools.values()].map((t) => describeTool(t, (s) => this.out(s))) };
      case "tools/call":
        return this.callTool(params);
      case "resources/list":
        return {
          resources: [...this.resources.values()].map((r) => ({
            uri: r.uri,
            name: r.name,
            description: r.description,
            mimeType: r.mimeType,
          })),
        };
      case "resources/templates/list":
        return {
          resourceTemplates: this.templates.map((t) => ({
            uriTemplate: t.uriTemplate,
            name: t.name,
            description: t.description,
            mimeType: t.mimeType,
          })),
        };
      case "resources/read":
        return this.readResource(params);
      case "prompts/list":
        return {
          prompts: [...this.prompts.values()].map((p) => ({
            name: p.name,
            ...(p.title ? { title: p.title } : {}),
            description: this.out(p.description),
            arguments: p.arguments,
          })),
        };
      case "prompts/get":
        return this.getPrompt(params);
      default:
        throw rpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  private initialize(params: Record<string, unknown>): unknown {
    const { result, version } = initializeReply(params, {
      name: this.options.name,
      version: this.options.version,
      instructions: this.options.instructions,
      listChanged: this.options.listChanged === true,
      resources: this.resources.size > 0 || this.templates.length > 0,
      prompts: this.prompts.size > 0,
      log: this.log,
    });
    this.negotiatedVersion = version;
    return result;
  }

  private async callTool(params: Record<string, unknown>): Promise<unknown> {
    const name = params.name;
    if (typeof name !== "string") throw rpcError(INVALID_PARAMS, "tools/call requires a string `name`");
    const tool = this.tools.get(name);
    if (!tool) throw rpcError(INVALID_PARAMS, `Unknown tool: ${name}`);
    let args = (params.arguments as Record<string, unknown> | undefined) ?? {};
    // A footer's cursor, `offset="50@3fa2c1"`: the handler reads the offset; the revision is checked below.
    const cursor = parseCursor(args.offset);
    if (cursor) args = { ...args, offset: cursor.offset };

    // Rejected in-band, like a handler error: the model reads the message and
    // retries with the right spelling, instead of getting unfiltered rows for a
    // filter it misspelt.
    const problems = validateArguments(tool.inputSchema, args);
    if (problems.length) {
      this.log(`tools/call ${name} rejected: ${problems.join(" ")}`);
      this.calls.push({ tool: name, chars: 0, ms: 0, isError: true, empty: false });
      return { content: [{ type: "text", text: this.visible(`Invalid arguments for ${name}:\n${problems.map((p) => `- ${p}`).join("\n")}`) }], isError: true };
    }

    args = meantArguments(args);
    const started = Date.now();
    const token = (params._meta as { progressToken?: unknown } | undefined)?.progressToken;
    const notify = this.notifier;
    let step = 0;
    const extras: ToolExtras =
      notify && (typeof token === "string" || typeof token === "number")
        ? {
            progress: (message, done, total) => {
              // The spec wants `progress` to grow with every notification.
              step = Math.max(step + 1, done ?? 0);
              notify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: step, ...(total ? { total: Math.max(total, step) } : {}), message: visibleName(message) } });
            },
          }
        : {};
    try {
      const result = await tool.handler(args, extras);
      this.log(`tools/call ${name} -> ${result.text.length} chars in ${Date.now() - started}ms`);
      logCall(name, args, result, Date.now() - started);
      this.calls.push({ tool: name, chars: result.text.length, ms: Date.now() - started, isError: result.isError === true, empty: isEmpty(result.text) });
      const clamped = takeClampNotes(args);
      // Shown before it is cut: an escape is longer than the character it stands for.
      const shown = this.visible(clamped.length ? `${clamped.join(" ")}\n\n${result.text}` : result.text, result.mentionGuards);
      const text = await this.shape(shown, args, cursor);
      const note = this.options.annotate ? await this.options.annotate(name).catch(() => null) : null;
      return {
        content: [{ type: "text", text: note ? `${text}\n\n${this.visible(note)}` : text }],
        ...(result.isError ? { isError: true } : {}),
      };
    } catch (e) {
      // A thrown handler is still a *tool* error: report it in-band so the model
      // sees the message instead of an opaque transport failure.
      const msg = e instanceof Error ? e.message : String(e);
      logCall(name, args, { text: msg, isError: true }, Date.now() - started);
      this.calls.push({ tool: name, chars: msg.length, ms: Date.now() - started, isError: true, empty: false });
      this.log(`tools/call ${name} failed: ${msg}`);
      return { content: [{ type: "text", text: `Error: ${this.visible(msg)}` }], isError: true };
    }
  }

  /** Text as it leaves the server: through the options' `rewrite`, when there is one. */
  private out(text: string): string {
    return this.options.rewrite ? this.options.rewrite(text) : text;
  }

  /** Text holding words of the repository, as it leaves the server: each name on one line, hidden characters shown. */
  private visible(text: string, mentionGuards = false): string {
    const names = this.options.brokenNames?.();
    return sanitizeOutput(this.out(names ? joinBrokenNames(text, names) : text), { mentionGuards });
  }

  /** A resource's text: JSON keeps parsing to the same value, anything else is shown like an answer. */
  private resourceText(text: string, mimeType: string | undefined): string {
    return mimeType === "application/json" ? visibleJsonText(this.out(text)) : this.visible(text);
  }

  /**
   * An answer as it goes out: its page footers bound to the analysis revision
   * (and a note when the cursor it was asked with is from another one), then
   * cut to the answer budget unless the call set its own `maxTokens`.
   */
  private async shape(text: string, args: Record<string, unknown>, cursor: { offset: number; revision: string } | null): Promise<string> {
    if (this.options.revision && (cursor || text.includes("`offset="))) {
      const revision = await this.options.revision().catch(() => null);
      if (revision) {
        text = bindCursors(text, revision);
        if (cursor && cursor.revision !== revision) text = `${staleCursorNote(cursor.offset)}\n\n${text}`;
      }
    }
    if (args.maxTokens !== undefined) return text;
    const env = Number(process.env.CLARIFYDOC_MCP_MAX_TOKENS);
    return fitAnswer(text, this.options.maxAnswerTokens ?? (env > 0 ? env : DEFAULT_ANSWER_TOKENS));
  }

  private async readResource(params: Record<string, unknown>): Promise<unknown> {
    const uri = params.uri;
    if (typeof uri !== "string") throw rpcError(INVALID_PARAMS, "resources/read requires a string `uri`");
    const resource = this.resources.get(uri);
    if (resource) {
      const text = this.resourceText(await resource.read(), resource.mimeType);
      return { contents: [{ uri, mimeType: resource.mimeType, text }] };
    }
    for (const t of this.templates) {
      const vars = matchUriTemplate(t.uriTemplate, uri);
      if (!vars) continue;
      const text = await t.read(vars);
      if (text === null) break;
      return { contents: [{ uri, mimeType: t.mimeType, text: this.resourceText(text, t.mimeType) }] };
    }
    throw rpcError(INVALID_PARAMS, `Unknown resource: ${uri}`);
  }

  private getPrompt(params: Record<string, unknown>): unknown {
    const name = params.name;
    if (typeof name !== "string") throw rpcError(INVALID_PARAMS, "prompts/get requires a string `name`");
    const prompt = this.prompts.get(name);
    if (!prompt) throw rpcError(INVALID_PARAMS, `Unknown prompt: ${name}`);
    const raw = (params.arguments as Record<string, unknown> | undefined) ?? {};
    const args: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === "string" && v.trim()) args[k] = v.trim();
    const missing = prompt.arguments.filter((a) => a.required && !args[a.name]).map((a) => a.name);
    if (missing.length) throw rpcError(INVALID_PARAMS, `Prompt ${name} needs: ${missing.join(", ")}`);
    return {
      description: this.out(prompt.description),
      messages: [{ role: "user", content: { type: "text", text: this.out(prompt.render(args)) } }],
    };
  }
}

/**
 * The variables of a level-1 URI template (`clarifydoc://file/{path}`) in
 * `uri`, or null when it does not match. The last variable takes the rest of
 * the URI, slashes included, so a project path needs no escaping.
 */
export function matchUriTemplate(template: string, uri: string): Record<string, string> | null {
  const names: string[] = [];
  const source = template.split(/(\{[^}]+\})/).map((part, i, all) => {
    const m = /^\{([^}]+)\}$/.exec(part);
    if (!m) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    names.push(m[1]!);
    return i === all.length - 2 && all[all.length - 1] === "" ? "(.+)" : "([^/]+)";
  }).join("");
  const match = new RegExp(`^${source}$`).exec(uri);
  if (!match) return null;
  const vars: Record<string, string> = {};
  names.forEach((n, i) => { vars[n] = decodeURIComponent(match[i + 1]!); });
  return vars;
}

function describeTool(tool: McpTool, out: (text: string) => string) {
  return {
    name: tool.name,
    description: out(tool.description),
    inputSchema: tool.inputSchema,
    annotations: {
      ...(tool.title ? { title: tool.title } : {}),
      readOnlyHint: tool.readOnly !== false,
      openWorldHint: false,
    },
    ...(tool.alwaysLoad ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
  };
}

/**
 * `CLARIFYDOC_MCP_LOG=<file>`: one JSON line per tool call — the tool, its
 * arguments (long values cut), how long the answer was and took, whether it
 * was an error or an empty result (a miss ends in `Next: …`). Local only: it
 * shows which descriptions send an agent the wrong way in a real session,
 * and is sent nowhere. A write that fails is dropped.
 */
/** A miss: the answer ends in a `Next: …` line. */
const isEmpty = (text: string) => /(?:^|\n)Next: [^\n]*$/.test(text);

/**
 * Bytes per answer section: the text split at its markdown headings (`# `, `## `…), the lead before the
 * first one named `(lead)`. Same-titled sections add up; past 24 titles the rest are `(other)`. The log
 * only — what a client receives is untouched.
 */
export function sectionBytes(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (name: string, chunk: string) => {
    if (!chunk) return;
    const key = name in out || Object.keys(out).length < 24 ? name : "(other)";
    out[key] = (out[key] ?? 0) + Buffer.byteLength(chunk, "utf8") + 1;
  };
  let name = "(lead)";
  let chunk: string[] = [];
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence ? /^#{1,6}\s+(.+?)\s*$/.exec(line) : null;
    if (m) {
      add(name, chunk.join("\n"));
      name = cutText(m[1]!, 60);
      chunk = [line];
    } else chunk.push(line);
  }
  add(name, chunk.join("\n"));
  return out;
}

function logCall(tool: string, args: Record<string, unknown>, result: ToolResult, ms: number): void {
  const file = process.env.CLARIFYDOC_MCP_LOG;
  if (!file) return;
  const short = Object.fromEntries(
    Object.entries(args).map(([k, v]) => {
      const text = typeof v === "string" ? v : JSON.stringify(v);
      return [k, text && text.length > 200 ? `${cutText(text, 200)}… (${text.length} chars)` : v];
    }),
  );
  const line = { at: new Date().toISOString(), tool, args: short, chars: result.text.length, bytes: Buffer.byteLength(result.text, "utf8"), sections: sectionBytes(result.text), ms, isError: result.isError === true, empty: isEmpty(result.text) };
  try {
    appendFileSync(file, JSON.stringify(line) + "\n");
  } catch {
    // Logging must never fail a call.
  }
}

interface RpcError extends Error {
  rpcCode?: number;
  data?: unknown;
}

function rpcError(code: number, message: string, data?: unknown): RpcError {
  const e = new Error(message) as RpcError;
  e.rpcCode = code;
  e.data = data;
  return e;
}

function rpcFailure(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

export interface StdioOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  /**
   * Low-level line writer, taking precedence over `output`. `startMcpServer`
   * passes one so it can keep a handle on the REAL stdout after diverting
   * `process.stdout.write` (the analyzer draws a progress line straight to the
   * descriptor, which would otherwise land in the middle of a frame).
   */
  writeLine?: (line: string) => void;
  /** Called when the input stream ends (the client disconnected). */
  onClose?: () => void;
}

/** One message read off the wire, with the framing it arrived in. */
export interface WireFrame {
  text: string;
  /** True for `Content-Length: N` framing, false for one JSON message per line. */
  framed: boolean;
}

const CL_PREFIX = "content-length:";

/**
 * Splits a byte stream into messages. Each message is framed either LSP-style
 * (`Content-Length: N\r\n\r\n<N bytes>`) or as one line of JSON; which one is
 * decided per message from its first bytes, so a client may use either (or mix).
 * Chunks may split a header, a body or a multi-byte character anywhere.
 */
export class FrameReader {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: string | Buffer): WireFrame[] {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    this.buf = this.buf.length ? Buffer.concat([this.buf, bytes]) : bytes;
    return this.drain(false);
  }

  /** The stream ended: a final unterminated line still counts. */
  end(): WireFrame[] {
    return this.drain(true);
  }

  private drain(final: boolean): WireFrame[] {
    const frames: WireFrame[] = [];
    for (;;) {
      // Blank lines between messages carry nothing.
      let skip = 0;
      while (skip < this.buf.length && (this.buf[skip] === 0x0a || this.buf[skip] === 0x0d)) skip++;
      if (skip) this.buf = this.buf.subarray(skip);
      if (!this.buf.length) break;

      const head = this.buf.subarray(0, CL_PREFIX.length).toString("latin1").toLowerCase();
      const maybeFramed = CL_PREFIX.startsWith(head) || head === CL_PREFIX;
      if (head === CL_PREFIX) {
        const sep = this.headerEnd();
        if (!sep) {
          if (final) this.buf = Buffer.alloc(0);
          break;
        }
        const header = this.buf.subarray(0, sep.at).toString("latin1");
        const match = /content-length:\s*(\d+)/i.exec(header);
        const length = match ? Number(match[1]) : NaN;
        if (!Number.isSafeInteger(length)) {
          // Unreadable header: drop it and keep going rather than wedge the stream.
          this.buf = this.buf.subarray(sep.at + sep.len);
          frames.push({ text: "", framed: true });
          continue;
        }
        const start = sep.at + sep.len;
        if (this.buf.length < start + length) {
          if (final) this.buf = Buffer.alloc(0);
          break;
        }
        frames.push({ text: this.buf.subarray(start, start + length).toString("utf8"), framed: true });
        this.buf = this.buf.subarray(start + length);
        continue;
      }
      if (maybeFramed && !final && this.buf.length < CL_PREFIX.length) break; // too short to tell
      const newline = this.buf.indexOf(0x0a);
      if (newline === -1) {
        if (!final) break;
        frames.push({ text: this.buf.toString("utf8"), framed: false });
        this.buf = Buffer.alloc(0);
        break;
      }
      frames.push({ text: this.buf.subarray(0, newline).toString("utf8"), framed: false });
      this.buf = this.buf.subarray(newline + 1);
    }
    return frames;
  }

  private headerEnd(): { at: number; len: number } | null {
    const crlf = this.buf.indexOf("\r\n\r\n");
    const lf = this.buf.indexOf("\n\n");
    if (crlf !== -1 && (lf === -1 || crlf < lf)) return { at: crlf, len: 4 };
    if (lf !== -1) return { at: lf, len: 2 };
    return null;
  }
}

/** A message as written on the wire in the given framing. */
export function encodeFrame(message: unknown, framed: boolean): string {
  const body = JSON.stringify(message);
  return framed ? `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}` : body + "\n";
}

/**
 * Serve a session over stdio: newline-delimited JSON or `Content-Length`
 * framing, answered in the framing each message used. Messages are dispatched as they
 * arrive without waiting for the previous one to finish, so a slow tool call
 * (an analysis run) never blocks a `ping`; each response is written in one
 * piece, which keeps interleaving safe.
 */
export function serveStdio(server: McpSession, options: StdioOptions = {}): Promise<void> {
  // Annotated (not inferred): process.stdin's concrete type unions its `on`
  // overloads with the interface's, which TypeScript then refuses to call.
  const input: NodeJS.ReadableStream = options.input ?? process.stdin;
  const output: NodeJS.WritableStream = options.output ?? process.stdout;

  return new Promise<void>((resolve) => {
    const reader = new FrameReader();
    let lastFramed = false;
    const pending = new Set<Promise<void>>();

    const emit = options.writeLine ?? ((line: string) => void output.write(line));
    const write = (response: JsonRpcResponse, framed: boolean) => {
      emit(encodeFrame(response, framed));
    };
    server.setNotifier((message) => emit(encodeFrame(message, lastFramed)));

    const handleFrame = ({ text, framed }: WireFrame) => {
      lastFramed = framed;
      const trimmed = text.trim();
      if (!trimmed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        write({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "Parse error" } }, framed);
        return;
      }
      // JSON-RPC batches were dropped in MCP 2025-06-18 but cost nothing to accept.
      const messages = Array.isArray(parsed)
        ? (parsed as JsonRpcMessage[])
        : [parsed as JsonRpcMessage];
      for (const message of messages) {
        const task: Promise<void> = server
          .handleMessage(message)
          .then((response) => {
            if (response) write(response, framed);
          })
          .finally(() => pending.delete(task));
        pending.add(task);
      }
    };

    input.on("data", (chunk: string | Buffer) => {
      for (const frame of reader.push(chunk)) handleFrame(frame);
    });
    input.on("end", () => {
      for (const frame of reader.end()) handleFrame(frame);
      void Promise.allSettled([...pending]).then(() => {
        options.onClose?.();
        resolve();
      });
    });
    input.on("error", () => {
      options.onClose?.();
      resolve();
    });
  });
}
