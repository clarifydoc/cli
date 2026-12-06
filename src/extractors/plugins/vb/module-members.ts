import type { ClassInfo, FunctionInfo, ProjectGlobal } from "../../../types/analysis.js";
import { matchingParen } from "../shared/text-scan.js";
import { vbCodeText } from "./di.js";

/**
 * The procedures a file puts in its project's global scope (`FileAnalysis.projectGlobals`).
 *
 *  - VB.NET: the members of a `Module` — callable from any file of the project without the module's name — except the
 *    `Private` and `Protected` ones. A member of a `Class` is reached through an instance or the class name only.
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
    if (cls.kind !== undefined || !/^\s*(?:(?:Public|Private|Friend|Partial)\s+)*Module\b/i.test(vbCodeText(lines[cls.line - 1] ?? ""))) continue;
    if (/\bPrivate\b/i.test(vbCodeText(lines[cls.line - 1] ?? ""))) continue;
    const namespace = (namespaces ??= vbNamespaceByLine(lines))[cls.line - 1];
    for (const m of cls.methods) {
      if (hidden(m.line) || /^New$/i.test(m.name) || /^op_/.test(m.name)) continue;
      out.push({ name: m.name, symbol: `${cls.name}.${m.name}`, module: cls.name, ...(namespace ? { namespace } : {}) });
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

/** A statement that declares locals (`Dim a, b(3) As Long`, `Static n`, `Const k = 1`); statements after a `:` are read apart. */
const DECLARES = /^\s*(?:Dim|Static|Const)\s+(.*)$/i;
/** `For [Each] x`, `Using x As`, `Catch ex As`: the name a statement binds. */
const BINDS = /^\s*(?:For\s+(?:Each\s+)?|Using\s+|Catch\s+)([A-Za-z_]\w*)/i;

/**
 * Marks `CallInfo.withMember` on a call written `.Name(…)` (a `With` member), and `CallInfo.boundLocally` on the bare calls of a name the procedure declares itself — a parameter, a `Dim` /
 * `Static` / `Const` local, a `For` or `Using` variable (`Dim IID(3&) As Long` … `IID(0&)` indexes an array, it
 * calls nothing): the local shadows a procedure of that name, in this file or another module's. VB names are
 * case-insensitive. `code` is the file's lines with comments and strings blanked.
 */
export function markVbLocalCalls(code: readonly string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    if (fn.calls.length === 0) continue;
    const declared = new Map<string, number>();
    for (const p of fn.params) declared.set(p.name.toLowerCase(), fn.line);
    for (let n = fn.line; n <= Math.min(fn.endLine, code.length); n++) {
      for (const part of (code[n - 1] ?? "").split(/:(?!=)/)) {
        const bound = BINDS.exec(part)?.[1];
        if (bound && !declared.has(bound.toLowerCase())) declared.set(bound.toLowerCase(), n);
        const list = DECLARES.exec(part)?.[1];
        if (list === undefined) continue;
        for (const declarator of splitDeclarators(list)) {
          const name = /^\s*(?:WithEvents\s+)?([A-Za-z_]\w*)/i.exec(declarator)?.[1];
          if (name && !declared.has(name.toLowerCase())) declared.set(name.toLowerCase(), n);
        }
      }
    }
    for (const call of fn.calls) {
      if (call.column !== undefined) {
        const written = assignsTo(code[call.line - 1] ?? "", call.column, call.name);
        if (written) call.written = written === "object" ? "object" : true;
      }
      if (call.name.includes(".")) continue;
      // `.Name(…)` in a `With` block is a member of the block's object: never the local, never a module procedure.
      if (call.column !== undefined && code[call.line - 1]?.[call.column - 1] === ".") {
        call.withMember = true;
        continue;
      }
      const at = declared.get(call.name.toLowerCase());
      if (at === undefined || call.line < at) continue;
      // `Dim player As New Player()`: the type after `New` is no call of the local `player` (the names fold together).
      if (call.column !== undefined && /\bNew\s+$/i.test((code[call.line - 1] ?? "").slice(0, call.column))) continue;
      call.boundLocally = true;
    }
  }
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
function splitDeclarators(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < list.length; k++) {
    const ch = list[k];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      out.push(list.slice(start, k));
      start = k + 1;
    }
  }
  out.push(list.slice(start));
  return out;
}
