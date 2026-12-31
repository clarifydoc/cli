import type { ClassInfo, FileAnalysis } from "../../../types/analysis.js";
import type { Calls, Place } from "./calls.js";
import { nameAtEnd, type CSource } from "./c-source.js";
import { lastOf, type Classes, type ClassRef } from "./classes.js";
import { MFC_DIALOG, MFC_STANDARD, type MapEntry } from "./mfc.js";

/** A class of MFC that shows a dialog of a script: `class CLineupBox : public CDialog { enum { IDD = IDD_LINEUP }; … }`. */
export interface Box<R> {
  of: ClassRef;
  /** The id as the class or a base states it. */
  id: string;
  resource: R;
  sure: boolean;
}

/** A call that shows a box: `box.DoModal()`, `box.Create(IDD_LINEUP, this)`, `sheet.AddPage(&box)`. */
export interface Shown<R> extends Place {
  box: Box<R>;
  at: number;
  callee: string;
}

export interface MfcBoxes<R> {
  boxes: ReadonlyArray<Box<R>>;
  /** What the class runs for a control: the method its message map names, or that of a base; `OnOK` for `IDOK`. */
  running(of: ClassRef, id: string): Promise<Place[]>;
  /** The methods that the message maps of the classes that show no dialog name for a menu item. */
  commands(id: string): Promise<Place[]>;
  /** What `source` shows. */
  shown(source: CSource): Array<Shown<R>>;
}

/** The MFC calls that show the box of an object. */
export const SHOWS_BOX = /(?:^|\.)(?:DoModal|Create|AddPage)$/;

interface Around<R> {
  cFiles: readonly FileAnalysis[];
  classes: Classes;
  calls: Calls;
  sourceOf(a: FileAnalysis): Promise<CSource | null>;
  dialogNamed(name: string, files: readonly FileAnalysis[]): Promise<{ hit: R; sure: boolean } | null>;
}

export async function readBoxes<R>({ cFiles, classes, calls, sourceOf, dialogNamed }: Around<R>): Promise<MfcBoxes<R>> {
  const boxes = new Map<ClassInfo, Box<R>>();
  const isBox = (of: ClassRef): boolean => classes.outerBases(of).some((b) => MFC_DIALOG.test(b));
  /** The id a class states itself: as `IDD`, or in what a constructor hands to the base. Undefined for none, null for several. */
  const ownId = async (of: ClassRef): Promise<string | null | undefined> => {
    const source = await sourceOf(of.file);
    const inside = source?.mfc().ids.filter(({ line }) => {
      const around = of.file.classes.filter((k) => !k.extension && k.line <= line && line <= k.endLine);
      return around.length > 0 && around.reduce((a, b) => (b.line >= a.line ? b : a)) === of.cls;
    });
    if (inside?.length) return inside.length === 1 ? inside[0]!.id : null;
    const bases = new Set([of.cls.extends, ...of.cls.implements].filter((b) => b !== null).map(lastOf));
    const handed = new Set<string>();
    for (const { method } of classes.own(of, lastOf(of.cls.name))) {
      for (const c of method.calls) {
        const first = bases.has(lastOf(c.name)) ? /^@(\w+)$/.exec(c.argKinds?.[0] ?? "")?.[1] : undefined;
        if (first && !method.params.some((p) => p.name === first)) handed.add(first);
      }
    }
    return handed.size > 1 ? null : [...handed][0];
  };
  const maps = new Map<ClassInfo, MapEntry[]>();
  for (const file of cFiles) {
    if (file.language !== "cpp") continue;
    for (const cls of file.classes) {
      if (cls.extension) continue;
      const of = { file, cls };
      if (!isBox(of)) continue;
      for (const k of classes.chain(of)) {
        const id = await ownId(k);
        if (id === undefined) continue;
        // Which of several it shows, only the constructor that is called says; the one of a base it is not.
        if (id === null) break;
        // The file with the class's bodies includes the header of the ids; its own header may not.
        const files = [...new Set([...classes.parts(of).filter((p) => p.cls.extension), of].map((p) => p.file))];
        const found = await dialogNamed(id, files);
        if (found) boxes.set(cls, { of, id, resource: found.hit, sure: found.sure });
        break;
      }
    }
  }
  const mapsRead = async (): Promise<void> => {
    for (const file of cFiles) {
      // A message map names methods of its class.
      if (file.language !== "cpp" || file.classes.length === 0) continue;
      if (!file.classes.some((cls) => classes.outerBases(classes.owning(cls.name, file) ?? { file, cls }).some((b) => /^C[A-Z]/.test(b)))) continue;
      const source = await sourceOf(file);
      for (const map of source?.mfc().maps ?? []) {
        const of = classes.named(map.cls, file) ?? classes.owning(map.cls, file);
        if (of) maps.set(of.cls, [...(maps.get(of.cls) ?? []), ...map.entries]);
      }
    }
  };
  await mapsRead();
  const distinct = async (methods: Iterable<{ of: ClassRef; name: string }>): Promise<Place[]> => {
    const out = new Map<string, Place>();
    for (const { of, name } of methods) {
      const place = await calls.methodOf(of, name, 0);
      if (place) out.set(`${place.source.file.filePath}\0${place.fn.symbol}\0${place.fn.line}`, place);
    }
    return [...out.values()];
  };
  const commanded = new Map<string, Array<{ of: ClassRef; name: string }>>();
  for (const file of cFiles) {
    for (const cls of file.classes) {
      const of = { file, cls };
      if (cls.extension || boxes.has(cls) || !maps.has(cls) || isBox(of)) continue;
      for (const { id, method, isCommand } of maps.get(cls)!) if (isCommand) commanded.set(id, [...(commanded.get(id) ?? []), { of, name: method }]);
    }
  }
  return {
    boxes: [...boxes.values()],
    async running(of, id) {
      for (const k of classes.chain(of)) {
        const named = (maps.get(k.cls) ?? []).filter((e) => e.id === id);
        if (named.length > 0) return distinct(named.map((e) => ({ of, name: e.method })));
      }
      const standard = MFC_STANDARD.get(id);
      return standard ? distinct([{ of, name: standard }]) : [];
    },
    commands: async (id) => distinct(commanded.get(id) ?? []),
    shown(source) {
      const out: Array<Shown<R>> = [];
      for (const fn of source.functions) {
        const place = { source, fn };
        for (const callee of new Set(fn.calls)) {
          if (!SHOWS_BOX.test(callee)) continue;
          const what = lastOf(callee);
          const receiver = callee.split(".").slice(0, -1);
          for (const { at, args } of source.callsIn(fn, callee)) {
            const line = source.lineAt(at);
            const object = what === "AddPage" ? null : calls.objectOf(receiver, place, line);
            // `CDialog::DoModal()` in the class's own `DoModal` shows nothing of its own.
            if (object?.isThis && what === "DoModal" && (receiver.length > 0 || fn.name === what)) continue;
            const page = what === "AddPage" ? nameAtEnd(args[0]?.text ?? "") : null;
            const of = page ? calls.objectOf(page.split("."), place, line)?.cls : object?.cls;
            const box = of && boxes.get(of.cls);
            if (box && (what !== "Create" || createsIt(args, box, classes))) out.push({ ...place, box, at, callee });
          }
        }
      }
      return out;
    },
  };
}

/** `Create(IDD, this)`, or the id by any of its names; or the class's own `Create`, whatever it is handed. */
function createsIt<R>(args: ReadonlyArray<{ text: string }>, box: Box<R>, classes: Classes): boolean {
  const names = args.slice(0, 2).map((a) => nameAtEnd(a.text.trim().replace(/^MAKEINTRESOURCE[AW]?\s*(?=\()/, "")));
  return names.some((name) => name !== null && (lastOf(name) === "IDD" || name === box.id)) || classes.chain(box.of).some((c) => classes.own(c, "Create").length > 0);
}
