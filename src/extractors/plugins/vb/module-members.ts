import type { CallInfo, ClassInfo, FunctionInfo, ProjectGlobal } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { matchingParen } from "../shared/text-scan.js";
import { stateChainedCalls } from "./chained-receivers.js";
import { inlineVbAttributes, splitVbAttributes, vbAttributeName } from "./request-schema.js";
import { DECLARES, moduleVariableLists, typeReaders } from "./object-types.js";
import { vbCodeText, vbDeclarationLines } from "./source-lines.js";
import { bodyStart, continuesStatement, followsExpression, splitWithRows, withBlocksOf, type WithLookup } from "./with-blocks.js";

/**
 * The procedures a file puts in its project's global scope (`FileAnalysis.projectGlobals`).
 *
 *  - VB.NET: the members of a `Module` — callable from any file of the project without the module's name — except the
 *    `Private` and `Protected` ones, and the `Shared` ones of a `Class` or `Structure` (`ofType`), which a file calls
 *    bare only after an `Imports` of the type itself (`Imports League.Rules`): their namespace is the path around the type.
 *  - VB6: the procedures of a standard module (`.bas`), global to the project and never imported, except the
 *    `Private` ones. The module's name is `Attribute VB_Name` (the file's name when the attribute is absent), which a
 *    qualified call may write (`Helpers.LogIt`). A form or class module's procedures are its own.
 *
 * Plugins state the facts; core decides which call reaches which (the names are case-insensitive, `Private` hides).
 */
export function extractVbProjectGlobals(lines: string[], classes: ClassInfo[], functions: FunctionInfo[], filePath: string): ProjectGlobal[] {
  const out: ProjectGlobal[] = [];
  const hidden = (line: number): boolean => /\b(?:Private|Protected)\b/i.test(vbCodeText(lines[line - 1] ?? ""));
  if (/\.bas$/i.test(filePath)) {
    const module = vbModuleName(lines, filePath);
    for (const fn of functions) {
      if (fn.name.includes(".") || fn.name === "<setup>" || hidden(fn.line)) continue;
      out.push({ name: fn.name, symbol: fn.name, module });
    }
    return out;
  }
  let namespaces: string[] | undefined;
  for (const cls of classes) {
    const header = vbCodeText(lines[cls.line - 1] ?? "").replace(/^\s*(?:<[^<>]*>\s*)*/, "");
    if (cls.kind !== undefined || /\bPrivate\b/i.test(header)) continue;
    const isModule = /^(?:(?:Public|Friend|Partial)\s+)*Module\b/i.test(header);
    const members = cls.methods.filter((m) => !hidden(m.line) && !/^New$/i.test(m.name) && !/^op_/.test(m.name) &&
      (isModule || /\bShared\b/i.test(vbCodeText(lines[m.line - 1] ?? ""))));
    if (members.length === 0) continue;
    let namespace = (namespaces ??= vbNamespaceByLine(lines))[cls.line - 1];
    if (!isModule) {
      const outer = classes.filter((c) => c !== cls && c.line < cls.line && c.endLine >= cls.endLine).sort((a, b) => a.line - b.line);
      namespace = [...(namespace ? [namespace] : []), ...outer.map((c) => c.name)].join(".");
    }
    for (const m of members) {
      out.push({ name: m.name, symbol: `${cls.name}.${m.name}`, module: cls.name, ...(namespace ? { namespace } : {}), ...(isModule ? {} : { ofType: true as const }) });
    }
  }
  return out;
}

/** The namespace each line sits in (`League.Home` inside `Namespace League` / `Namespace Home`), "" outside one; index = line - 1. */
function vbNamespaceByLine(lines: string[]): string[] {
  const out: string[] = [];
  const open: string[] = [];
  for (const line of lines) {
    const code = vbCodeText(line);
    const begin = /^\s*Namespace\s+([A-Za-z_][\w.]*)/i.exec(code)?.[1];
    if (begin) open.push(open.length > 0 ? `${open[open.length - 1]}.${begin}` : begin);
    out.push(open[open.length - 1] ?? "");
    if (/^\s*End\s+Namespace\b/i.test(code)) open.pop();
  }
  return out;
}

/**
 * The namespaces whose module procedures a file's code reaches bare (`FileAnalysis.openNamespaces`): each `Namespace`
 * block it declares with every enclosing prefix (inside `League.Home` the members of `League` are in scope too), and
 * each `Imports League` (an alias `Imports L = League` opens nothing).
 */
export function extractVbOpenNamespaces(lines: string[]): string[] {
  const open = new Set<string>();
  for (const namespace of vbNamespaceByLine(lines)) {
    for (let at = namespace.length; at > 0; at = namespace.lastIndexOf(".", at - 1)) open.add(namespace.slice(0, at));
  }
  for (const line of lines) {
    const imported = /^\s*Imports\s+([A-Za-z_][\w.]*)\s*$/i.exec(vbCodeText(line))?.[1];
    if (imported) open.add(imported);
  }
  return [...open];
}

/** Members every .NET object has, which a bare call in any class reaches before a module procedure. */
const OBJECT_MEMBERS = ["ToString", "Equals", "GetHashCode", "GetType", "Finalize", "MemberwiseClone"];
/** The members of the WinForms `Control` family (a form, a user control) and of a WPF window a bare call in its code reaches. */
const WINDOW_MEMBERS = [
  "Show", "ShowDialog", "Hide", "Close", "Activate", "Focus", "Select", "Refresh", "Invalidate", "Update", "Dispose", "Validate",
  "BringToFront", "SendToBack", "CenterToScreen", "PerformLayout", "SuspendLayout", "ResumeLayout", "CreateGraphics", "DragMove",
  "FindForm", "Invoke", "BeginInvoke", "EndInvoke", "SelectNextControl", "ResetText", "FindName", "FindResource", "Measure", "Arrange", "UpdateLayout", "Contains", "GetChildAtPoint", "PointToClient", "PointToScreen", "Scale", "SetBounds", "ScrollControlIntoView",
];
/** The members of an ASP.NET `Page` a bare call in its code reaches. */
const PAGE_MEMBERS = ["DataBind", "FindControl", "MapPath", "RenderControl", "ResolveUrl", "ResolveClientUrl", "LoadControl", "Validate", "Dispose", "Focus"];
/** The framework bases (by their last name segment, case-folded) whose members the plugin lists. */
const FRAMEWORK_BASES = new Map<string, readonly string[]>([
  ["form", WINDOW_MEMBERS], ["usercontrol", WINDOW_MEMBERS], ["control", WINDOW_MEMBERS], ["window", WINDOW_MEMBERS],
  ["page", PAGE_MEMBERS],
]);

/** `ClassInfo.baseMembers` for a class extending a framework base the plugin lists (`Form`, `System.Windows.Forms.Form`); `undefined` for any other base. */
export function vbBaseMembers(extendsName: string | null | undefined): string[] | undefined {
  if (!extendsName) return undefined;
  const base = FRAMEWORK_BASES.get(extendsName.slice(extendsName.lastIndexOf(".") + 1).trim().toLowerCase());
  return base ? [...new Set([...base, ...OBJECT_MEMBERS])] : undefined;
}

/**
 * Marks `FunctionInfo.accessor` on the VB6 `Property Get` (`"get"`) and `Property Let` / `Property Set` (`"set"`)
 * procedures: the twins of one name are the two accessors of one property, which a read and a write tell apart.
 */
export function markVbAccessors(lines: string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    const kind = /\bProperty\s+(Get|Let|Set)\b/i.exec(vbCodeText(lines[fn.line - 1] ?? ""))?.[1];
    if (!kind) continue;
    const lower = kind.toLowerCase();
    fn.accessor = lower === "get" ? "get" : "set";
    if (lower === "set") fn.accessorObject = true;
  }
}

/** Marks the first parameter of an `<Extension>` procedure as the receiver (`ParamInfo.isReceiver`): `cup.Kickoff(1)` calls `Kickoff(cup As Cup, hour As Integer)`. */
export function markVbExtensions(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    if (!fn.params[0]) continue;
    const inline = /^\s*((?:<[^<>"]*(?:"[^"]*"[^<>"]*)*>\s*)+)/.exec(lines[fn.line - 1] ?? "")?.[1];
    const attributes = [...fn.decorators, ...(inline ? inlineVbAttributes(inline) : [])].flatMap(splitVbAttributes);
    if (attributes.some((a) => /^Extension$/i.test(vbAttributeName(a)))) fn.params[0].isReceiver = true;
  }
}

/** The intrinsic members of a VB6 `Form` / `UserControl` / `PropertyPage` that a bare call in its code reaches (`Show`, `Refresh`, `Print`). */
const VB6_FORM_MEMBERS = [
  "Show", "Hide", "Refresh", "Print", "Move", "Cls", "SetFocus", "Circle", "Line", "PSet", "Point", "Scale", "ScaleX", "ScaleY",
  "TextWidth", "TextHeight", "ZOrder", "Drag", "PopupMenu", "PrintForm", "OLEDrag", "SaveAs",
];

/** A VB6 form, user control or property page: the framework members a bare call reaches before any module procedure (`FileAnalysis.implicitMembers`). */
export function extractVbImplicitMembers(_lines: string[], filePath: string): string[] {
  return /\.(?:frm|ctl|pag|dsr)$/i.test(filePath) ? [...new Set(VB6_FORM_MEMBERS)] : [];
}

/** `Attribute VB_Name = "Helpers"`, else the file's stem. */
function vbModuleName(lines: string[], filePath: string): string {
  for (const line of lines) {
    const m = /^\s*Attribute\s+VB_Name\s*=\s*"([A-Za-z_]\w*)"/i.exec(line);
    if (m) return m[1]!;
  }
  const base = filePath.slice(filePath.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]*$/, "");
}

/** `For [Each] x`, `Using x As`, `Catch ex As`: the name a statement binds. */
const BINDS = /^\s*(?:For\s+(?:Each\s+)?|Using\s+|Catch\s+)([A-Za-z_]\w*)/i;

/**
 * Marks `CallInfo.withMember` on a call written `.Name(…)` (a `With` member; with `CallInfo.withSubjects` where the block's
 * object is not the file's own, see with-blocks.ts), and `CallInfo.boundLocally` on the bare calls of a name the
 * procedure declares itself — a parameter, a `Dim` / `Static` / `Const` local, a `For` or `Using` variable (`Dim IID(3&) As Long` … `IID(0&)` indexes an array, it
 * calls nothing): the local shadows a procedure of that name, in this file or another module's. VB names are
 * case-insensitive.
 */
export function markVbLocalCalls(lines: readonly string[], fns: readonly FunctionInfo[], filePath = ""): void {
  const code = vbDeclarationLines([...lines]).map(vbCodeText);
  // VB.NET states a property's two accessors in one block: a read and a write reach one procedure, so no twin row.
  const net = /\.vb$/i.test(filePath);
  const twins = !net;
  let declared: ModuleDeclarations | undefined;
  const typesIn = typeReaders(code, fns, filePath, () => vbModuleName([...lines], filePath));
  for (const fn of fns) {
    if (fn.calls.length === 0) continue;
    const locals = new Map<string, number>();
    for (const p of fn.params) locals.set(p.name.toLowerCase(), fn.line);
    for (let n = fn.line; n <= Math.min(fn.endLine, code.length); n++) {
      for (const part of (code[n - 1] ?? "").split(/:(?!=)/)) {
        const bound = BINDS.exec(part)?.[1];
        if (bound && !locals.has(bound.toLowerCase())) locals.set(bound.toLowerCase(), n);
        const list = DECLARES.exec(part)?.[1];
        if (list === undefined) continue;
        for (const declarator of splitDeclarators(list)) {
          const name = /^\s*(?:WithEvents\s+)?([A-Za-z_]\w*)/i.exec(declarator)?.[1];
          if (name && !locals.has(name.toLowerCase())) locals.set(name.toLowerCase(), n);
        }
      }
    }
    if (net) stateHandedConstruction(code, fn);
    const types = typesIn(fn);
    const blocks = withBlocksOf(code, fn, types);
    if (blocks) splitWithRows(code, fn, blocks, CALL_SITE, /\.vbs?$/i.test(filePath));
    if (net) stateChainedCalls(code, fn, types);
    for (const call of fn.calls) {
      if (call.column !== undefined && !continuesStatement(code, call.line)) {
        const written = assignsTo(code[call.line - 1] ?? "", call.column, call.name);
        if (written) call.written = written === "object" ? "object" : true;
      }
      const dotted = call.column !== undefined && code[call.line - 1]?.[call.column - 1] === ".";
      if (call.withSubjects) continue;
      const object = dotted && blocks && !followsExpression(code, call.line, call.column!) ? blocks(call.line, call.column!) : undefined;
      // Another object's member (`.Size(1)` or `.Captain.Size(1)` in `With other`): its declared type answers, or nothing does.
      if (object && !object.own) {
        call.withMember = true;
        call.withSubjects = object.subjects;
        continue;
      }
      if (call.name.includes(".")) continue;
      // `.Name(…)` in a `With` block is a member of the block's object: never the local, never a module procedure.
      if (dotted) {
        call.withMember = true;
        continue;
      }
      const at = locals.get(call.name.toLowerCase());
      if (at === undefined || call.line < at) continue;
      // `Dim player As New Player()`: the type after `New` is no call of the local `player` (the names fold together).
      if (call.column !== undefined && /\bNew\s+$/i.test((code[call.line - 1] ?? "").slice(0, call.column))) continue;
      call.boundLocally = true;
    }
    if (twins) addWrittenTwinRows(code, fn, (declared ??= moduleDeclarations(code, fns)), blocks);
  }
}

/**
 * `Me.New(home, away)` in a constructor hands the construction to another one of the class, `MyBase.New(…)` to one of the
 * base (`CallInfo.delegates`, `CallInfo.argCount`): the overload that takes that many arguments. The list may run over lines.
 */
function stateHandedConstruction(code: readonly string[], fn: FunctionInfo): void {
  if (!/(?:^|\.)New$/i.test(fn.name)) return;
  for (const call of fn.calls) {
    if (call.column === undefined || !/^(?:Me|MyClass|MyBase)\.New$/i.test(call.name)) continue;
    const last = Math.min(fn.endLine, call.line + MAX_ARGUMENT_LINES, code.length);
    const text = [(code[call.line - 1] ?? "").slice(call.column + call.name.length), ...code.slice(call.line, last)].join("\n");
    const open = /^\s*\(/.exec(text)?.[0].length ?? 0;
    const close = open > 0 ? matchingParen(text, open - 1) : 0;
    if (close < 0) continue;
    const list = open > 0 ? text.slice(open, close).replace(/\s_[ \t]*\n/g, " ") : "";
    call.argCount = list.trim() === "" ? 0 : splitTopLevel(list, { brackets: "(){}", quotes: "", tail: "keep" }).length;
    if (!/^MyBase/i.test(call.name)) call.delegates = true;
  }
}
/** How many lines an argument list is read over. */
const MAX_ARGUMENT_LINES = 40;

/** `ReDim [Preserve] a(n), .b(m)`: arrays, whatever declared them (a `With` member's too). */
const REDIMS = /^\s*ReDim\s+(?:Preserve\s+)?(.*)$/i;
/**
 * What a file declares outside its procedures, lower-case: variables (`Private mGoals(10) As Long`), the fields of
 * its types, and its properties (`Property Get Goals`).
 */
interface ModuleDeclarations {
  variables: Set<string>;
  fields: Set<string>;
  properties: Set<string>;
}

function moduleDeclarations(code: readonly string[], fns: readonly FunctionInfo[]): ModuleDeclarations {
  const properties = new Set(fns.filter((fn) => fn.accessor).map((fn) => fn.name.slice(fn.name.lastIndexOf(".") + 1).toLowerCase()));
  const out: ModuleDeclarations = { variables: new Set(), fields: new Set(), properties };
  for (const { list } of moduleVariableLists(code, fns, (field) => addDeclarator(out.fields, field))) {
    for (const declarator of splitDeclarators(list)) addDeclarator(out.variables, declarator);
  }
  return out;
}

/** The name a declarator declares (`WithEvents btn As Button`, `mGoals(10) As Long`, `.Bays(3)` after `ReDim`), lower-cased into `out`. */
function addDeclarator(out: Set<string>, declarator: string): void {
  const name = /^\s*(?:WithEvents\s+)?\.?([A-Za-z_]\w*)/i.exec(declarator)?.[1];
  if (name) out.add(name.toLowerCase());
}

/** A procedure's own header line: its name followed by a parameter list is a declaration, no call. */
const HEADER_LINE = /^\s*(?:(?:Public|Private|Friend|Protected|Static|Shared|Overrides|Overridable|NotOverridable|MustOverride|Overloads|Shadows|Default|Partial|Async|Iterator|ReadOnly|WriteOnly)\s+)*(?:Sub|Function|Property|Event|Declare|Delegate)\b/i;

/**
 * A call site: a name, qualified or not, whose argument list opens after it; group 1 holds the dot of a `With`
 * member (`.Size(`), which no expression stands before (`Squad(1).Size(` is no `With` member).
 */
const CALL_SITE = /(?<![\w.)\]"!])(\.?)([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(?=\s*\()/g;

/**
 * A procedure that reads and writes one property (`n = Size()` then `Size() = n + 1`) holds the two sites under one
 * call row, since the recorder keeps a name once: the row says what its first site does. The other kind gets a row of
 * its own, so each twin of a `Property Get` / `Let` pair is reached. A `With` member's site (`.Size() = 2`) counts
 * as one too, in a block of the file's own object only (`With Me`): another object's member is none of this file's properties. No property
 * stands behind a local (`Dim Goals(3)`), a variable of the file's module level (`Private mGoals(10) As Long`), a field
 * of a type the file declares (`.Bays(1)`, `garage.Bays(1)`; a bare name the file also declares a property of is the
 * property's) or a name the procedure `ReDim`s: those, and names the procedure only reads or only writes, keep their
 * one row. A line that continues a statement starts no assignment, except after `Then _` or `Else _`.
 */
function addWrittenTwinRows(code: readonly string[], fn: FunctionInfo, declared: ModuleDeclarations, blocks: WithLookup | null): void {
  const last = Math.min(fn.endLine, code.length);
  // The header's own lines, ` _`-continued (`aGoals() As Long, _`), declare: none is a call site.
  const body = bodyStart(code, fn);
  const arrays = new Set<string>();
  for (let n = body; n <= last; n++) {
    for (const part of (code[n - 1] ?? "").split(/:(?!=)/)) {
      const list = REDIMS.exec(part)?.[1];
      if (list !== undefined) for (const declarator of splitDeclarators(list)) addDeclarator(arrays, declarator);
    }
  }
  const first = new Map<string, CallInfo>();
  for (const call of fn.calls) {
    if (call.boundLocally || call.withSubjects || call.column === undefined) continue;
    const key = call.name.toLowerCase();
    if (declared.variables.has(key) || arrays.has(key)) continue;
    // A field shares its name with a property of the class that keeps its state in the type (`This.Goals(i)` behind
    // `Property Get Goals(i)`): an unqualified site of that name is the property's.
    const field = key.slice(key.lastIndexOf(".") + 1);
    if (declared.fields.has(field) && (key.includes(".") || !declared.properties.has(key))) continue;
    if (!first.has(key)) first.set(key, call);
  }
  if (first.size === 0) return;
  const added = new Set<string>();
  const twins: CallInfo[] = [];
  for (let n = body; n <= last; n++) {
    const text = code[n - 1] ?? "";
    if (!text.includes("(") || HEADER_LINE.test(text)) continue;
    CALL_SITE.lastIndex = 0;
    for (let m = CALL_SITE.exec(text); m; m = CALL_SITE.exec(text)) {
      const name = m[2]!;
      const row = first.get(name.toLowerCase());
      // A member of another object's `With` block reaches none of this file's properties.
      if (!row || (m[1] && !blocks?.(n, m.index)?.own)) continue;
      const column = m.index + m[1]!.length;
      const written = continuesStatement(code, n) ? false : assignsTo(text, column, name);
      if (!!written === !!row.written) continue;
      const key = `${name.toLowerCase()}\0${written ? "w" : "r"}`;
      if (added.has(key)) continue;
      added.add(key);
      const twin: CallInfo = { ...row, line: n, column };
      delete twin.written;
      delete twin.withMember;
      if (written) twin.written = written === "object" ? "object" : true;
      if (m[1]) twin.withMember = true;
      twins.push(twin);
    }
  }
  if (twins.length === 0) return;
  fn.calls.push(...twins);
  fn.calls.sort((a, b) => a.line - b.line);
}

/**
 * `"object"` when the call written at `column` of `text` is the target of a `Set` assignment, `true` for any other
 * assignment, else false: only an optional `Set` / `Let` (and a `With` member's dot) before it, and after its argument list (balanced parentheses)
 * an `=` that is no comparison (`Goals(club) = 3`, `Set Captain(slot) = x`).
 */
function assignsTo(text: string, column: number, name: string): boolean | "object" {
  const lead = /^\s*(?:(Set|Let)\s+)?\.?$/i.exec(text.slice(0, column));
  if (!lead || !text.startsWith(name, column)) return false;
  let at = column + name.length;
  while (text[at] === " " || text[at] === "\t") at++;
  if (text[at] === "(") {
    const close = matchingParen(text, at);
    if (close < 0) return false;
    at = close + 1;
  }
  if (!/^\s*=(?![=<>])/.test(text.slice(at))) return false;
  return lead[1]?.toLowerCase() === "set" ? "object" : true;
}

/** The declarators of a `Dim` list: split at commas outside parentheses. */
const splitDeclarators = (list: string): string[] => splitTopLevel(list, { brackets: "()", quotes: "", tail: "keep" });
