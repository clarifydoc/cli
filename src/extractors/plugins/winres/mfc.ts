/** What a C++ file states about its dialogs through the macros of MFC: message maps, and the dialog a class names as `IDD`. */

import { callArgsAt, lineIndex } from "../shared/text-scan.js";

/** One line of a message map that a control or a menu item comes to: `ON_BN_CLICKED(IDC_KICK, OnKick)`. */
export interface MapEntry {
  id: string;
  method: string;
  /** `ON_COMMAND`: a menu item's as well as a button's. */
  isCommand: boolean;
}

export interface MessageMap {
  /** The class as written. */
  cls: string;
  entries: MapEntry[];
}

export interface MfcSource {
  maps: MessageMap[];
  /** Each `enum { IDD = IDD_LINEUP }`. */
  ids: Array<{ id: string; line: number }>;
}

const MAP = /\bBEGIN_MESSAGE_MAP\s*\(\s*([\w:]+)\s*,/g;
const ENTRY = /\bON_(?:(?:BN|EN|CBN|LBN|STN|CLBN)_\w+|(COMMAND|COMMAND_EX)|(CONTROL|NOTIFY|NOTIFY_EX))\s*\(/g;
const DIALOG_ID = /\benum\b[^{};]*\{[^{}]*?\bIDD\s*=\s*([A-Za-z_]\w*)/g;
const METHOD = /^\s*&?\s*(?:\w+\s*::\s*)*([A-Za-z_]\w*)\s*$/;

/** A class whose base is one of these shows the dialog of its `IDD`. */
export const MFC_DIALOG = /^(?:CDialog(?:Ex|Bar)?|CDHtmlDialog|CPropertyPage(?:Ex)?|CMFCPropertyPage|CPaneDialog|COlePropertyPage|CFormView|C(?:Dao|OleDB)?RecordView)$/;
/** What such a class runs for the two buttons no message map needs to name. */
export const MFC_STANDARD: ReadonlyMap<string, string> = new Map([["IDOK", "OnOK"], ["IDCANCEL", "OnCancel"]]);

export function readMfc(code: string): MfcSource {
  const maps: MessageMap[] = [];
  const ids: MfcSource["ids"] = [];
  if (code.includes("BEGIN_MESSAGE_MAP")) {
    for (const m of code.matchAll(MAP)) {
      const end = code.indexOf("END_MESSAGE_MAP", m.index);
      if (end < 0) break;
      const entries: MapEntry[] = [];
      for (const e of code.slice(m.index, end).matchAll(ENTRY)) {
        const args = callArgsAt(code, m.index + e.index + e[0].length - 1);
        // `ON_CONTROL(code, id, method)`, every other `(id, method)`.
        const [id, method] = e[2] ? [args[1], args[2]] : [args[0], args[1]];
        const name = METHOD.exec(method?.text ?? "")?.[1];
        const of = /^\s*([A-Za-z_]\w*)\s*$/.exec(id?.text ?? "")?.[1];
        if (name && of) entries.push({ id: of, method: name, isCommand: !!e[1] });
      }
      maps.push({ cls: m[1]!, entries });
    }
  }
  if (/\bIDD\b/.test(code)) {
    const lineAt = lineIndex(code);
    for (const m of code.matchAll(DIALOG_ID)) ids.push({ id: m[1]!, line: lineAt(m.index) });
  }
  return { maps, ids };
}
