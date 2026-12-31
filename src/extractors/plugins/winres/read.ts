/**
 * The dialogs and menus of a Windows resource script (`.rc`, and the `.dlg` files it includes).
 *
 *  - `NAME DIALOG[EX] …` is a screen of type `Dialog` whose components are its controls; `NAME MENU[EX]` one of type
 *    `Menu`: a popup is a component with its items as children.
 *  - Both are functions of the same name too: the thing `DialogBox(…, MAKEINTRESOURCE(NAME), …)` reaches (`openers.ts`).
 *  - A control is named by its id (`IDC_PLAYERS`), one without an id of its own (`-1`, `IDC_STATIC`) by its type.
 *  - A button, a field, a list and a menu item are interactive elements, their handler written `NAME.ID`: the script
 *    states the id and nothing of the code; `openers.ts` finds the function that tests it.
 *  - Of two resources of one type and name in a file (the arms of an `#ifdef`) the first stands. A menu named like a
 *    dialog of the file is `NAME.menu`.
 *
 * The language of a screen is what `LANGUAGE` states; of one kept once per language in a file the first stands.
 *
 * Sizes are written in dialog units, a quarter and an eighth of the font's average character. They are given in pixels
 * of the 8 point font those dialogs use (6 × 13), so a screen drawing has the shape of the window.
 */

import type { FunctionInfo, InteractiveElementInfo, ScreenComponentCategory, ScreenComponentInfo, ScreenInfo } from "../../../types/analysis.js";
import { statedAt } from "./language.js";
import { tokensOf, type Token } from "./tokens.js";

const DIALOG = /^DIALOG(?:EX)?$/i;
const MENU = /^MENU(?:EX)?$/i;
const RESOURCE = /^(?:DIALOG|DIALOGEX|MENU|MENUEX|STRINGTABLE|ACCELERATORS|VERSIONINFO|ICON|CURSOR|BITMAP|RCDATA|FONT)$/i;

interface Kind {
  type: string;
  category: ScreenComponentCategory;
  element?: InteractiveElementInfo["element"];
}

const BUTTON: Kind = { type: "Button", category: "action", element: "button" };
const CHECK_BOX: Kind = { type: "CheckBox", category: "action", element: "input" };
const RADIO_BUTTON: Kind = { type: "RadioButton", category: "action", element: "input" };
const GROUP_BOX: Kind = { type: "GroupBox", category: "container" };
const LABEL: Kind = { type: "Label", category: "display" };
const ICON: Kind = { type: "Icon", category: "display" };
const EDIT: Kind = { type: "Edit", category: "input", element: "input" };
const LIST_BOX: Kind = { type: "ListBox", category: "data", element: "select" };
const COMBO_BOX: Kind = { type: "ComboBox", category: "input", element: "select" };
const SCROLL_BAR: Kind = { type: "ScrollBar", category: "input", element: "input" };

/** The control statements, with the order of what each writes. */
const CONTROLS = new Map<string, { kind: Kind; written: "text" | "bare" | "control" }>([
  ...(["PUSHBUTTON", "DEFPUSHBUTTON", "PUSHBOX"] as const).map((k) => [k, { kind: BUTTON, written: "text" }] as const),
  ...(["CHECKBOX", "AUTOCHECKBOX", "STATE3", "AUTO3STATE"] as const).map((k) => [k, { kind: CHECK_BOX, written: "text" }] as const),
  ...(["RADIOBUTTON", "AUTORADIOBUTTON"] as const).map((k) => [k, { kind: RADIO_BUTTON, written: "text" }] as const),
  ...(["LTEXT", "CTEXT", "RTEXT"] as const).map((k) => [k, { kind: LABEL, written: "text" }] as const),
  ["GROUPBOX", { kind: GROUP_BOX, written: "text" }],
  ["ICON", { kind: ICON, written: "text" }],
  ["EDITTEXT", { kind: EDIT, written: "bare" }],
  ["LISTBOX", { kind: LIST_BOX, written: "bare" }],
  ["COMBOBOX", { kind: COMBO_BOX, written: "bare" }],
  ["SCROLLBAR", { kind: SCROLL_BAR, written: "bare" }],
  ["CONTROL", { kind: LABEL, written: "control" }],
]);

const HEADER = new Set(["STYLE", "EXSTYLE", "CAPTION", "MENU", "CLASS", "FONT", "LANGUAGE", "CHARACTERISTICS", "VERSION"]);
const NO_ID = new Set(["-1", "0", "65535", "0xffff", "idc_static", ""]);
const JOINS = new Set([",", "|", "(", "+", "-"]);

const opens = (t: Token): boolean => (t.kind === "mark" && t.text === "{") || (t.kind === "word" && /^BEGIN$/i.test(t.text));
const closes = (t: Token): boolean => (t.kind === "mark" && t.text === "}") || (t.kind === "word" && /^END$/i.test(t.text));

/** One comma-separated part of a statement. */
interface Part {
  tokens: Token[];
  /** As written, without spaces. */
  text: string;
}

function partsOf(tokens: readonly Token[]): Part[] {
  const out: Part[] = [];
  let part: Token[] = [];
  let depth = 0;
  const end = (): void => void out.push({ tokens: part, text: part.map((t) => t.text).join("") });
  for (const t of tokens) {
    if (t.kind === "mark" && t.text === "(") depth++;
    else if (t.kind === "mark" && t.text === ")") depth--;
    if (t.kind === "mark" && t.text === "," && depth <= 0) {
      end();
      part = [];
    } else part.push(t);
  }
  end();
  return out;
}

/**
 * The parts with the id apart that a missing comma left on the text: `MENUITEM "&Goal" IDM_GOAL`. `isMissing` tells it from
 * a macro the text goes on with (`"Cup " CUP_YEAR, IDC_YEAR`), by the parts behind.
 */
function withTextApart(parts: Part[], isMissing: () => boolean): Part[] {
  const tokens = parts[0]?.tokens ?? [];
  const id = tokens.at(-1);
  if (tokens.length < 2 || id!.kind !== "word" || tokens.slice(0, -1).some((t) => t.kind !== "string") || !isMissing()) return parts;
  const text = tokens.slice(0, -1);
  return [{ tokens: text, text: text.map((t) => t.text).join("") }, { tokens: [id!], text: id!.text }, ...parts.slice(1)];
}

/** A size or place: a number, or numbers added up; null for a name the script does not define here. */
function numberOf(part: Part | undefined): number | null {
  if (!part || part.tokens.length === 0) return null;
  let sum = 0;
  let sign = 1;
  for (const t of part.tokens) {
    if (t.text === "-") sign = -1;
    else if (t.text === "+") sign = 1;
    else if (t.kind === "word" && /^(?:0x[\da-f]+|\d+)L?$/i.test(t.text)) {
      sum += sign * Number(t.text.replace(/L$/i, ""));
      sign = 1;
    } else return null;
  }
  return sum;
}

const across = (units: number): number => Math.round(units * 1.5);
const down = (units: number): number => Math.round(units * 1.625);

/** The words a person reads: the mnemonic's `&` and the key after a tab are not among them. */
function captionOf(text: string): string | null {
  const label = text.split(/[\t\b]/)[0]!.replace(/&(&?)/g, "$1").trim();
  return label || null;
}

/** The style words of a statement; a style taken off (`NOT WS_VISIBLE`) as `!WS_VISIBLE`. */
function stylesOf(parts: readonly Part[]): Set<string> {
  const out = new Set<string>();
  for (const { tokens } of parts) {
    tokens.forEach((t, i) => {
      if (t.kind === "word") out.add((/^NOT$/i.test(tokens[i - 1]?.text ?? "") ? "!" : "") + t.text.toUpperCase());
    });
  }
  return out;
}

/** What a `CONTROL` of a window class is: a `button` is told apart by its style. */
function controlKind(windowClass: Part | undefined, styles: ReadonlySet<string>): Kind {
  const name = windowClass?.text ?? "";
  switch (name.toLowerCase()) {
    case "button":
    case "0x0080":
      if (styles.has("BS_GROUPBOX")) return GROUP_BOX;
      if (styles.has("BS_RADIOBUTTON") || styles.has("BS_AUTORADIOBUTTON")) return RADIO_BUTTON;
      if (["BS_CHECKBOX", "BS_AUTOCHECKBOX", "BS_3STATE", "BS_AUTO3STATE"].some((s) => styles.has(s))) return CHECK_BOX;
      return BUTTON;
    case "edit":
      return EDIT;
    case "static":
      return styles.has("SS_ICON") ? ICON : LABEL;
    case "listbox":
      return LIST_BOX;
    case "combobox":
      return COMBO_BOX;
    case "scrollbar":
      return SCROLL_BAR;
    default:
      return { type: name || "Control", category: "custom" };
  }
}

/** A control or menu item with the id its handler is found by; `id` null for one the program cannot tell from others. */
interface Read {
  component: ScreenComponentInfo;
  id: string | null;
  kind: Kind;
}

function component(name: string, kind: Pick<Kind, "type" | "category">, caption: string | null, line: number): ScreenComponentInfo {
  return {
    name, componentType: kind.type, category: kind.category, caption, position: null, align: null, visible: true,
    children: [], events: [], dataBindings: [], line,
  };
}

/** The control statement that starts at `head`, its arguments in `parts`. */
function readControl(head: Token, stated: Part[]): Read | null {
  const { kind: named, written } = CONTROLS.get(head.text.toUpperCase())!;
  // Behind a text and its id come four numbers, behind those of a `CONTROL` its class.
  const parts = withTextApart(stated, () => {
    if (written === "control") return stated[1]?.tokens[0]?.kind === "string" || stated.length < 8;
    return numberOf(stated[1]) === null ? stated.length < 6 && named !== ICON : numberOf(stated[5]) === null;
  });
  const [text, id, at] = written === "bare" ? [undefined, parts[0], 1] : [parts[0], parts[1], written === "control" ? 4 : 2];
  if (!id) return null;
  // An extended control may write its styles last, a `CONTROL` before the place.
  const styles = stylesOf([...(written === "control" ? parts.slice(3, 4) : []), ...parts.slice(at + 4)]);
  const kind = written === "control" ? controlKind(parts[2], styles) : named;
  const known = !NO_ID.has(id.text.toLowerCase());
  const caption = text?.tokens.some((t) => t.kind === "string") && kind !== ICON ? captionOf(text.text) : null;
  const out = component(known ? id.text : kind.type, kind, caption, head.line);
  const [left, top, width, height] = [0, 1, 2, 3].map((n) => numberOf(parts[at + n]));
  if (left != null && top != null) {
    if (width != null && height != null && width > 0 && height > 0) {
      out.position = { left: across(left), top: down(top), width: across(width), height: down(height) };
    } else out.origin = { left: across(left), top: down(top) };
  }
  if (styles.has("!WS_VISIBLE")) out.visible = false;
  const readOnly = styles.has("ES_READONLY");
  const disabled = styles.has("WS_DISABLED");
  if (readOnly || disabled) out.constraints = { ...(readOnly ? { readOnly } : {}), ...(disabled ? { disabled } : {}) };
  return { component: out, id: known ? id.text : null, kind };
}

interface Resource {
  name: string;
  type: "Dialog" | "Menu";
  caption: string | null;
  dimensions: ScreenInfo["dimensions"];
  components: ScreenComponentInfo[];
  items: Read[];
  /** What the `LANGUAGE` statement of its own, else the last one before it, states. */
  language: string | null;
  line: number;
  endLine: number;
}

/** Whether a resource definition starts at `i`: its name, then its type on the same line. */
function definesAt(tokens: readonly Token[], i: number, type: RegExp): boolean {
  const name = tokens[i]!;
  const word = tokens[i + 1];
  return name.first && name.kind !== "mark" && word?.kind === "word" && word.line === name.line && !word.first && type.test(word.text);
}

/** The index of the block's opener after a definition at `i`, or -1 where the next resource comes first. */
function blockAfter(tokens: readonly Token[], i: number): number {
  for (let j = i + 2; j < tokens.length; j++) {
    if (opens(tokens[j]!)) return j;
    if (definesAt(tokens, j, RESOURCE) && !HEADER.has(tokens[j]!.text.toUpperCase())) return -1;
  }
  return -1;
}

/** The index that ends the block opened at `open`: its closer, the next resource, or the end of the file. */
function blockEnd(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let j = open; j < tokens.length; j++) {
    const t = tokens[j]!;
    if (opens(t)) depth++;
    else if (closes(t) && --depth === 0) return j;
    else if (definesAt(tokens, j, /^(?:DIALOG|DIALOGEX|MENU|MENUEX)$/i) && tokens[j - 1]?.text !== ",") return j;
  }
  return tokens.length;
}

/** The statements of a block, cut where one of the `heads` starts; a word a comma or a `|` leads to starts none. */
function statements(tokens: readonly Token[], from: number, to: number, isHead: (word: string) => boolean): Array<{ head: Token; at: number; end: number }> {
  const out: Array<{ head: Token; at: number; end: number }> = [];
  for (let j = from; j < to; j++) {
    const t = tokens[j]!;
    const before = tokens[j - 1];
    if (t.kind !== "word" || !isHead(t.text.toUpperCase())) continue;
    if (before && ((before.kind === "mark" && JOINS.has(before.text)) || /^NOT$/i.test(before.text))) continue;
    if (out.length > 0) out[out.length - 1]!.end = j;
    out.push({ head: t, at: j, end: to });
  }
  return out;
}

function readDialog(tokens: readonly Token[], i: number, open: number, end: number): Omit<Resource, "name" | "language" | "line" | "endLine"> {
  const headers = statements(tokens, i + 2, open, (w) => HEADER.has(w));
  const placed = tokens.slice(i + 2, headers[0]?.at ?? open);
  // The memory options (`LOADONCALL MOVEABLE`) stand before the first number.
  const start = placed.findIndex((t) => /^[\d-]/.test(t.text));
  const place = partsOf(start < 0 ? [] : placed.slice(start));
  const width = numberOf(place[2]);
  const height = numberOf(place[3]);
  const title = headers.find((h) => /^CAPTION$/i.test(h.head.text));
  const items: Read[] = [];
  for (const s of statements(tokens, open + 1, end, (w) => CONTROLS.has(w))) {
    // The data of an extended control is its own block.
    const data = tokens.slice(s.at + 1, s.end).findIndex(opens);
    const read = readControl(s.head, partsOf(tokens.slice(s.at + 1, data < 0 ? s.end : s.at + 1 + data)));
    if (read) items.push(read);
  }
  return {
    type: "Dialog",
    caption: title ? captionOf(tokens.slice(title.at + 1, title.end).map((t) => t.text).join("")) : null,
    dimensions: width && height ? { width: across(width), height: down(height) } : null,
    components: items.map((r) => r.component),
    items,
  };
}

const POPUP: Kind = { type: "Popup", category: "navigation" };
const MENU_OPTION = /^(?:GRAYED|INACTIVE|CHECKED|HELP|BITMAP|OWNERDRAW|MENU(?:BAR)?BREAK|MF[ST]?_\w+)$/i;
const MENU_ITEM: Kind = { type: "MenuItem", category: "action", element: "button" };

/** Whether the word at `i` begins an item or a popup: one that a comma leads to is an id of that name. */
const startsMenuEntry = (tokens: readonly Token[], i: number): boolean => {
  const before = tokens[i - 1];
  return tokens[i]!.kind === "word" && /^(?:POPUP|MENUITEM)$/i.test(tokens[i]!.text) && !(before?.kind === "mark" && JOINS.has(before.text));
};

function readMenu(tokens: readonly Token[], open: number, end: number): Omit<Resource, "name" | "language" | "line" | "endLine"> {
  const components: ScreenComponentInfo[] = [];
  const items: Read[] = [];
  const parents: ScreenComponentInfo[][] = [components];
  let popup: ScreenComponentInfo | null = null;
  for (let j = open + 1; j < end; j++) {
    const t = tokens[j]!;
    if (opens(t)) {
      parents.push(popup ? popup.children : parents[parents.length - 1]!);
      popup = null;
      continue;
    }
    if (closes(t)) {
      if (parents.length > 1) parents.pop();
      continue;
    }
    if (!startsMenuEntry(tokens, j)) continue;
    const isPopup = /^POPUP$/i.test(t.text);
    let stop = j + 1;
    while (stop < end && !opens(tokens[stop]!) && !closes(tokens[stop]!) && !startsMenuEntry(tokens, stop)) stop++;
    const stated = partsOf(tokens.slice(j + 1, stop));
    const parts = withTextApart(stated, () => !isPopup && (!stated[1] || stated[1].tokens.some((w) => MENU_OPTION.test(w.text))));
    const written = parts[0]?.tokens[0];
    const caption = written?.kind === "string" ? captionOf(parts[0]!.text) : null;
    const siblings = parents[parents.length - 1]!;
    if (isPopup) {
      popup = component(caption ?? POPUP.type, POPUP, caption, t.line);
      siblings.push(popup);
    } else if (written && !/^SEPARATOR$/i.test(written.text)) {
      const id = parts[1]?.text ?? "";
      const known = !NO_ID.has(id.toLowerCase());
      const item = component(known ? id : MENU_ITEM.type, MENU_ITEM, caption, t.line);
      const styles = stylesOf(parts.slice(2));
      if (styles.has("GRAYED") || styles.has("INACTIVE")) item.constraints = { disabled: true };
      siblings.push(item);
      items.push({ component: item, id: known ? id : null, kind: MENU_ITEM });
    }
    j = stop - 1;
  }
  return { type: "Menu", caption: null, dimensions: null, components, items };
}

const read = new WeakMap<string[], Resource[]>();

/** Every dialog and menu of the file, in its order; read once per lines array. */
function resourcesOf(lines: string[]): Resource[] {
  const known = read.get(lines);
  if (known) return known;
  const out: Resource[] = [];
  read.set(lines, out);
  const text = lines.join("\n");
  if (!/\b(?:DIALOG|MENU)(?:EX)?\b/i.test(text)) return out;
  const tokens = tokensOf(text);
  const names = new Set<string>();
  let language: string | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const stated = statedAt(tokens, i);
    // One that a block follows is for that block alone.
    if (stated && !(tokens[stated.end] && opens(tokens[stated.end]!))) language = stated.language;
    const isDialog = definesAt(tokens, i, DIALOG);
    if (!isDialog && !definesAt(tokens, i, MENU)) continue;
    const open = blockAfter(tokens, i);
    if (open < 0) continue;
    const end = blockEnd(tokens, open);
    const resource = isDialog ? readDialog(tokens, i, open, end) : readMenu(tokens, open, end);
    let own: ReturnType<typeof statedAt>;
    for (let j = i + 2; j < open && !own; j++) own = statedAt(tokens, j);
    const written = tokens[i]!.text;
    const key = `${resource.type} ${written.toLowerCase()}`;
    const line = tokens[i]!.line;
    const endLine = (tokens[end] && closes(tokens[end]!) ? tokens[end]! : tokens[end - 1]!).line;
    i = end - 1;
    if (!written || names.has(key)) continue;
    names.add(key);
    out.push({ ...resource, name: written, language: own ? own.language : language, line, endLine });
  }
  for (const r of out) if (r.type === "Menu" && names.has(`Dialog ${r.name.toLowerCase()}`)) r.name += ".menu";
  for (const r of out) for (const i of r.items) if (i.id && i.kind.element) i.component.events = [`${eventOf(i.kind)} → ${r.name}.${i.id}`];
  return out;
}

/** What a person does with it. */
const eventOf = (kind: Kind): string => (kind.category === "action" ? "click" : "change");

export function winresFunctions(lines: string[]): FunctionInfo[] {
  return resourcesOf(lines).map((r) => ({
    name: r.name, params: [], returnType: null, isAsync: false, isExported: true, decorators: [], calls: [], line: r.line, endLine: r.endLine,
  }));
}

export function winresScreens(lines: string[], filePath: string): ScreenInfo[] {
  return resourcesOf(lines).map((r) => ({
    name: r.name, formType: r.type, caption: r.caption, dimensions: r.dimensions, components: r.components, filePath, routePath: null, navigatesTo: [],
    ...(r.language ? { language: r.language } : {}),
  }));
}

export function winresElements(lines: string[]): InteractiveElementInfo[] {
  return resourcesOf(lines).flatMap((r) =>
    r.items.flatMap(({ component: c, id, kind }) =>
      id && kind.element
        ? [{ element: kind.element, event: eventOf(kind), handler: `${r.name}.${id}`, line: c.line, ...(c.caption ? { caption: c.caption } : {}) }]
        : [],
    ),
  );
}
