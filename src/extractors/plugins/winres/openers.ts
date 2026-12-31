import { posix } from "node:path";
import { insideRoot } from "../../../core/inside-root.js";
import { readTextFile } from "../../../core/read-text-file.js";
import { isTestFile } from "../../../core/test-file-detector.js";
import type { FileAnalysis, ScreenInfo, SymbolLink } from "../../../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../../../types/language-plugin.js";
import { folderOf, normalizeJoin, sharedFolders } from "../shared/path-utils.js";
import { readCSource, type CFunction, type CSource, type Opening, type Places } from "./c-source.js";

/**
 * A dialog or menu and the C code around it. The script and the code share nothing but a name and the ids:
 *
 *  1. The function that opens it (`DialogBox(hInst, MAKEINTRESOURCE(DLG_SCORE), hWnd, lpProc)`, `LoadMenu`,
 *     `wc.lpszMenuName = …`) → the dialog, an `entry` link: core lists it as what starts the screen. Where the template
 *     is a parameter of the function, its callers are the ones that open: `ShowBox(DLG_SCORE, ScoreProc)`, through at
 *     most three such wrappers. Both arms of a condition open. A local opens what it was given; where a branch chose
 *     between several, each of them as `AMBIGUOUS`. A common dialog opens the template of its `lpTemplateName`.
 *     A program that loads a dialog itself opens the one it finds (`FindResource` with `RT_DIALOG`): as `AMBIGUOUS` where
 *     no `…Indirect` call of the function is given it. A function that hands back what it found is a wrapper too.
 *  2. The dialog → the procedure Windows hands its messages to: the call's fourth argument, a name or a variable
 *     `MakeProcInstance` filled. For a dialog the program found, that of the `…Indirect` call its handle comes to. A variable the function neither owns nor sets has what the other functions of the file
 *     give it, else those of the folder's files: one procedure answers, two or a value that cannot be read answer
 *     nothing. For a menu the `lpfnWndProc` of the class, for a common dialog its `lpfnHook`.
 *  3. A button, field or menu item → the function that tests its id (`case IDM_SCORE:`, `wParam == IDOK`): the
 *     procedure, else the one function of its folder it reaches that does, two calls deep. Where no procedure is known,
 *     or none tests such an id and it goes to another window (a menu's, or a procedure that sends its clicks on),
 *     the one function with a `case` of the id that the folder's message handlers (what tests `WM_COMMAND`) reach so;
 *     not for the ids every dialog has (`IDOK`), and never the procedure of another dialog or what it alone reaches.
 *
 * Which script a name means: a string in any letter case, a name as written. The script of the caller's own folder, else
 * the one sharing the most folders; two equally near decide nothing, and neither does one sharing fewer folders than
 * another script does: another program's dialog. A script counts as standing in the folder of each script that includes
 * it too (by path, else the one script of that file name). A number means only the caller's own folder. A template read
 * from a table or a call's answer opens nothing.
 */

/** A function and the source it stands in. */
interface Place {
  source: CSource;
  fn: CFunction;
}

/** The procedure that answers a dialog, by name, and the function that names it. */
interface Answer extends Place {
  procedure: string | null;
}

/** A function that opens the dialog a parameter names. */
interface Wrapper {
  source: CSource;
  /** Where the template, its type and the procedure stand among its parameters. */
  at: Places;
  /** It hands back what it found: the caller shows it. */
  isFind: boolean;
  /** What answers, where no parameter says it. */
  fixed: Answer | undefined;
  oneOfSeveral: boolean;
}

interface Resource {
  screen: ScreenInfo;
  analysis: FileAnalysis;
  line: number;
  folders: string[];
  isTest: boolean;
  /** The procedures its openers name. */
  procedures: Place[];
  /** The folders of the code that opens it. */
  openedFrom: Set<string>;
}

/** The buttons every dialog has: their `case` says nothing of which dialog is meant. */
const STANDARD_ID = /^ID(?:OK|CANCEL|ABORT|RETRY|IGNORE|YES|NO|CLOSE|HELP|TRYAGAIN|CONTINUE)$/;
const INCLUDE = /^[ \t]*(?:#[ \t]*include|rcinclude)[ \t]+["<]?([^\s"<>]+)/i;

const nearness = (from: string, folder: string): number => (from === folder ? Number.MAX_SAFE_INTEGER : sharedFolders(from, folder));
const nearestFolder = (from: string, folders: readonly string[], near = nearness): number => Math.max(...folders.map((f) => near(from, f)));

/** The nearest of `candidates` to `from`, or null where none or two are; `alone` when no other was in question. */
function nearestOf<T>(candidates: readonly T[], near: (c: T) => number): { hit: T; near: number; alone: boolean } | null {
  let best = -1;
  let hits: T[] = [];
  for (const c of candidates) {
    const n = near(c);
    if (n > best) {
      best = n;
      hits = [c];
    } else if (n === best) hits.push(c);
  }
  return hits.length === 1 ? { hit: hits[0]!, near: best, alone: candidates.length === 1 } : null;
}

const isC = (a: FileAnalysis): boolean => a.language === "c" || a.language === "cpp";
const OPENS = /^(?:(?:DialogBox|CreateDialog)(?:Param)?|LoadMenu|FindResource(?:Ex)?|RegisterClass(?:Ex)?|Choose(?:Font|Color)|Get(?:Open|Save)FileName|PrintDlg|FindText|ReplaceText)[AW]?$/;
/** How many wrappers may hand a template on before the one that opens it. */
const MAX_WRAPPERS = 3;
const callsOneOf = (a: FileAnalysis, wanted: (name: string) => boolean): boolean =>
  a.functions.some((f) => f.calls.some((c) => wanted(c.name))) || a.classes.some((k) => k.methods.some((m) => m.calls.some((c) => wanted(c.name))));

/** The folders each script stands in: its own, and those of the scripts that include it. */
async function foldersOf(scripts: readonly FileAnalysis[], read: (a: FileAnalysis) => Promise<string | null>): Promise<Map<string, string[]>> {
  const out = new Map(scripts.map((a) => [a.filePath, [folderOf(a.filePath)]]));
  const byPath = new Map(scripts.map((a) => [a.filePath.toLowerCase(), a.filePath]));
  const byFileName = new Map<string, string | null>();
  for (const a of scripts) {
    const name = posix.basename(a.filePath).toLowerCase();
    byFileName.set(name, byFileName.has(name) ? null : a.filePath);
  }
  for (const a of scripts) {
    const text = await read(a);
    if (!text) continue;
    const folder = folderOf(a.filePath);
    for (const line of text.split("\n")) {
      const written = INCLUDE.exec(line)?.[1];
      if (!written) continue;
      const target = written.replace(/\\+/g, "/").toLowerCase();
      const included = byPath.get(normalizeJoin(folder, target).toLowerCase()) ?? byFileName.get(posix.basename(target));
      const folders = included && included !== a.filePath ? out.get(included) : undefined;
      if (folders && !folders.includes(folder)) folders.push(folder);
    }
  }
  return out;
}

export const winresOpenersPass: ProjectPass = {
  label: "Windows dialogs and the C code that opens them",
  async run(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<number> {
    const scripts = analyses.filter((a) => a.language === "winres");
    if (!scripts.some((a) => a.screens?.length)) return 0;
    const read = async (a: FileAnalysis): Promise<string | null> => {
      const abs = insideRoot(ctx.projectRoot, a.filePath);
      if (!abs) return null;
      try {
        return await readTextFile(abs);
      } catch {
        return null;
      }
    };
    const folders = await foldersOf(scripts, read);
    const byName = new Map<string, Resource[]>();
    const resources: Resource[] = [];
    for (const analysis of scripts) {
      for (const screen of analysis.screens ?? []) {
        const line = analysis.functions.find((f) => f.name === screen.name)?.line ?? 1;
        const resource: Resource = {
          screen, analysis, line, folders: folders.get(analysis.filePath)!, isTest: isTestFile(analysis.filePath, analysis.language), procedures: [], openedFrom: new Set(),
        };
        resources.push(resource);
        const key = `${screen.formType} ${screen.name.replace(/\.menu$/, "").toLowerCase()}`;
        const list = byName.get(key);
        if (list) list.push(resource);
        else byName.set(key, [resource]);
      }
    }

    const sources = new Map<string, Promise<CSource | null>>();
    const sourceOf = (a: FileAnalysis): Promise<CSource | null> => {
      let source = sources.get(a.filePath);
      if (!source) sources.set(a.filePath, (source = read(a).then((text) => (text === null ? null : readCSource(a, text)))));
      return source;
    };
    const cFiles = analyses.filter(isC);
    const cByFolder = new Map<string, FileAnalysis[]>();
    const definers = new Map<string, FileAnalysis[]>();
    for (const a of cFiles) {
      const folder = folderOf(a.filePath);
      const list = cByFolder.get(folder);
      if (list) list.push(a);
      else cByFolder.set(folder, [a]);
      for (const f of a.functions) {
        const named = definers.get(f.name);
        if (!named) definers.set(f.name, [a]);
        else if (!named.includes(a)) named.push(a);
      }
    }

    const links: SymbolLink[] = [];
    const seen = new Set<string>();
    const link = (l: Omit<SymbolLink, "strategy" | "relation">): void => {
      const key = `${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.targetFile}\0${l.targetSymbol}`;
      if (seen.has(key)) return;
      seen.add(key);
      links.push({ ...l, strategy: "unique-global", relation: "calls" });
    };

    /** The function a name means in `from`: its own, else the nearest one another file can reach. */
    const functionNamed = async (name: string, from: CSource): Promise<Place | null> => {
      const own = from.functions.find((f) => f.name === name);
      if (own) return { source: from, fn: own };
      const isTest = isTestFile(from.file.filePath, from.file.language);
      const others = (definers.get(name) ?? []).filter(
        (a) => a.projectId === from.file.projectId && (isTest || !isTestFile(a.filePath, a.language)) && a.functions.some((f) => f.name === name && f.isExported),
      );
      const found = nearestOf(others, (a) => nearness(folderOf(from.file.filePath), folderOf(a.filePath)));
      const source = found && (await sourceOf(found.hit));
      const fn = source?.functions.find((f) => f.name === name);
      return source && fn ? { source, fn } : null;
    };

    /** The function that answers: the one named, else what a variable of the file or the program is given. */
    const answering = async ({ procedure, source, fn }: Answer): Promise<Place | null> => {
      if (!procedure) return null;
      // A parameter or a local is no function, whatever it is called.
      if (source.owns(procedure, fn)) return null;
      const named = await functionNamed(procedure, source);
      if (named) return named;
      const own = source.given(procedure);
      const setters = own.isPrivate || own.procedures.length > 0 ? [{ source, procedures: own.procedures }] : [];
      if (setters.length === 0) {
        const { filePath, language, projectId } = source.file;
        const isTest = isTestFile(filePath, language);
        for (const a of cByFolder.get(folderOf(filePath)) ?? []) {
          if (a.projectId !== projectId || (!isTest && isTestFile(a.filePath, a.language))) continue;
          const other = await sourceOf(a);
          const its = other?.given(procedure);
          if (other && its && !its.isPrivate) setters.push({ source: other, procedures: its.procedures });
        }
      }
      let answer: Place | null = null;
      for (const setter of setters) {
        for (const name of setter.procedures) {
          const place = name === null ? null : await functionNamed(name, setter.source);
          if (!place || (answer && answer.fn !== place.fn)) return null;
          answer = place;
        }
      }
      return answer;
    };

    const shared = new Map<string, number>();
    /** The most folders any script shares with a file. */
    const mostShared = (file: FileAnalysis): number => {
      const from = folderOf(file.filePath);
      const isTest = isTestFile(file.filePath, file.language);
      const key = `${file.projectId}\0${from}\0${isTest}`;
      let near = shared.get(key);
      if (near === undefined) {
        near = Math.max(...resources.filter((r) => r.analysis.projectId === file.projectId && (isTest || !r.isTest)).map((r) => nearestFolder(from, r.folders, sharedFolders)));
        shared.set(key, near);
      }
      return near;
    };

    /** `fixed` is what answers where the wrapper it calls says so itself. */
    const open = async (o: Opening, source: CSource, type: "Dialog" | "Menu", fixed?: Answer, isOnlyAnswer = true): Promise<void> => {
      const { file } = source;
      const from = folderOf(file.filePath);
      const isTest = isTestFile(file.filePath, file.language);
      const isNumber = /^\d+$/.test(o.resource);
      const named = (byName.get(`${type} ${o.resource.toLowerCase()}`) ?? []).filter(
        (r) =>
          r.analysis.projectId === file.projectId && (isTest || !r.isTest) &&
          (o.quoted || r.screen.name.replace(/\.menu$/, "") === o.resource) && (!isNumber || r.folders.includes(from)),
      );
      const found = nearestOf(named, (r) => nearestFolder(from, r.folders));
      if (!found || nearestFolder(from, found.hit.folders, sharedFolders) < mostShared(file)) return;
      const { screen, analysis, line } = found.hit;
      const sure = !o.oneOfSeveral && !o.isOnlyFound && (found.near === Number.MAX_SAFE_INTEGER || found.alone);
      link({
        sourceFile: file.filePath, sourceSymbol: o.in.symbol, sourceLine: o.line, callName: o.callName,
        targetFile: analysis.filePath, targetSymbol: screen.name, targetLine: line,
        confidence: sure ? "INFERRED" : "AMBIGUOUS", entry: true,
      });
      found.hit.openedFrom.add(from);
      const answer = await answering(fixed ?? { procedure: o.procedure, source, fn: o.in });
      if (!answer) return;
      if (!found.hit.procedures.some((p) => p.fn === answer.fn)) found.hit.procedures.push(answer);
      link({
        sourceFile: analysis.filePath, sourceSymbol: screen.name, sourceLine: line, callName: answer.fn.name,
        targetFile: answer.source.file.filePath, targetSymbol: answer.fn.symbol, targetLine: answer.fn.line,
        confidence: sure && isOnlyAnswer ? "INFERRED" : "AMBIGUOUS",
      });
    };

    // 1 and 2: the code that opens a dialog or menu, and the procedure it names.
    let wrappers = new Map<string, Wrapper[]>();
    const known = new Set<string>();
    /** A function that hands its parameter on is a wrapper: its callers open. One seen before, as in a circle, ends there. */
    const handOn = (o: Opening, source: CSource, into: Map<string, Wrapper[]>, fixed?: Answer): void => {
      const at = o.passedOn!;
      const answer = fixed ?? (at.procedure < 0 && !o.isOnlyFound ? { procedure: o.procedure, source, fn: o.in } : undefined);
      const key = `${source.file.filePath}\0${o.in.symbol}\0${at.resource}\0${at.type}\0${at.procedure}\0${o.isOnlyFound}\0${answer?.source.file.filePath}\0${answer?.procedure}`;
      if (known.has(key)) return;
      known.add(key);
      const list = into.get(o.in.name);
      const wrapper = { source, at, isFind: o.isOnlyFound, fixed: answer, oneOfSeveral: o.oneOfSeveral };
      if (list) list.push(wrapper);
      else into.set(o.in.name, [wrapper]);
    };
    for (const a of cFiles) {
      if (!callsOneOf(a, (name) => OPENS.test(name))) continue;
      const source = await sourceOf(a);
      if (!source) continue;
      for (const o of source.dialogs) {
        if (o.passedOn) handOn(o, source, wrappers);
        else await open(o, source, "Dialog");
      }
      for (const o of source.menus) if (!o.passedOn) await open(o, source, "Menu");
    }
    /** What calls of wrappers open, by call: a wrapper with two ways to open it may name another procedure on each. */
    const throughWrappers = new Map<string, Array<{ o: Opening; source: CSource; fixed?: Answer }>>();
    for (let depth = 0; depth < MAX_WRAPPERS && wrappers.size > 0; depth++) {
      const outer = new Map<string, Wrapper[]>();
      for (const a of cFiles) {
        const called = new Set<string>();
        callsOneOf(a, (name) => (wrappers.has(name) && called.add(name), false));
        for (const name of called) {
          const source = await sourceOf(a);
          if (!source) continue;
          // The function of that name the call means: the file's own, else the nearest one it can reach.
          const target = await functionNamed(name, source);
          for (const wrapper of wrappers.get(name)!) {
            if (wrapper.source !== target?.source) continue;
            for (const call of source.callsOf(name, wrapper.at, wrapper.isFind)) {
              const o = { ...call, oneOfSeveral: call.oneOfSeveral || wrapper.oneOfSeveral };
              if (o.passedOn) handOn(o, source, outer, wrapper.fixed);
              else {
                const key = `${source.file.filePath}\0${o.in.symbol}\0${o.line}\0${o.callName}\0${o.resource}`;
                const same = throughWrappers.get(key);
                if (same) same.push({ o, source, fixed: wrapper.fixed });
                else throughWrappers.set(key, [{ o, source, fixed: wrapper.fixed }]);
              }
            }
          }
        }
      }
      wrappers = outer;
    }
    for (const ways of throughWrappers.values()) {
      const answers = new Set(ways.map((w) => (w.fixed ?? w.o).procedure).filter((name) => name !== null));
      for (const { o, source, fixed } of ways) await open(o, source, "Dialog", fixed, answers.size < 2);
    }

    // 3: the function that tests the id of a control.
    const reaches = new Map<CFunction, Place[][]>();
    /** What a function runs: itself, what it calls in its own folder, and what those call. */
    const reachedFrom = async (start: Place): Promise<Place[][]> => {
      const known = reaches.get(start.fn);
      if (known) return known;
      const levels: Place[][] = [[start]];
      const visited = new Set([start.fn]);
      for (let depth = 0; depth < 2; depth++) {
        const next: Place[] = [];
        for (const { source, fn } of levels[depth]!) {
          for (const name of new Set(fn.calls)) {
            const called = await functionNamed(name, source);
            if (!called || visited.has(called.fn) || folderOf(called.source.file.filePath) !== folderOf(source.file.filePath)) continue;
            visited.add(called.fn);
            next.push(called);
          }
        }
        levels.push(next);
      }
      reaches.set(start.fn, levels);
      return levels;
    };
    const handlers = new Map<string, Promise<Place[]>>();
    /** The functions of a folder that take `WM_COMMAND`: where a click arrives. */
    const handlersIn = (folder: string): Promise<Place[]> => {
      let found = handlers.get(folder);
      if (!found) {
        found = (async () => {
          const out: Place[] = [];
          for (const a of cByFolder.get(folder) ?? []) {
            const source = await sourceOf(a);
            for (const t of source?.testing("WM_COMMAND") ?? []) out.push({ source: source!, fn: t.fn });
          }
          return out;
        })();
        handlers.set(folder, found);
      }
      return found;
    };
    const procedures = new Map<CFunction, Set<string>>();
    for (const r of resources) for (const p of r.procedures) procedures.set(p.fn, (procedures.get(p.fn) ?? new Set()).add(r.screen.formType));
    /** A window's procedure may answer for a menu it does not name; a dialog's answers for that dialog alone. */
    const answersAnother = (fn: CFunction, r: Resource): boolean => {
      const of = procedures.get(fn);
      return !!of && (r.screen.formType === "Dialog" || of.has("Dialog"));
    };
    for (const r of resources) {
      const elements = (r.analysis.interactiveElements ?? []).filter((e) => e.handler?.startsWith(`${r.screen.name}.`));
      for (const e of elements) {
        const id = e.handler!.slice(r.screen.name.length + 1);
        if (!/^[A-Za-z_]\w*$/.test(id)) continue;
        const answers = new Map<CFunction, { source: CSource; sure: boolean }>();
        for (const p of r.procedures) {
          const hit = tested(await reachedFrom(p), id, p.source.sendsOn(p.fn));
          if (hit) answers.set(hit.fn, { source: hit.source, sure: true });
        }
        // A window passes on the menu commands it does not know, to a window inside it; a dialog where its procedure says so.
        const isPassedOn = answers.size === 0 && (r.screen.formType === "Menu" || r.procedures.some((p) => p.source.sendsOn(p.fn)));
        if ((r.procedures.length === 0 || isPassedOn) && !STANDARD_ID.test(id)) {
          const cases = new Map<CFunction, CSource>();
          for (const folder of r.openedFrom.size > 0 ? r.openedFrom : r.folders) {
            for (const handler of await handlersIn(folder)) {
              if (answersAnother(handler.fn, r)) continue;
              for (const level of await reachedFrom(handler)) for (const p of level) if (tests(p, id, "isCase") && !answersAnother(p.fn, r)) cases.set(p.fn, p.source);
            }
          }
          if (cases.size === 1) for (const [fn, source] of cases) answers.set(fn, { source, sure: false });
        }
        for (const [fn, { source, sure }] of answers) {
          link({
            sourceFile: r.analysis.filePath, sourceSymbol: "<component>", sourceLine: e.line, callName: e.handler!,
            targetFile: source.file.filePath, targetSymbol: fn.symbol, targetLine: fn.line, confidence: sure ? "INFERRED" : "AMBIGUOUS",
          });
        }
      }
    }
    ctx.pendingLinks?.push(...links);
    return links.length;
  },
};

const tests = (p: Place, id: string, only?: "isCase" | "isClick"): boolean => p.source.testing(id).some((t) => t.fn === p.fn && (!only || t[only]));

/**
 * The function that tests `id`, the nearest level of calls first; two on one level decide nothing. A procedure that sends
 * its clicks on (`sendsOn`) must test the click: what it compares a state with, the other window may act on.
 */
function tested(levels: readonly Place[][], id: string, sendsOn: boolean): Place | null {
  for (const level of levels) {
    const hits = level.filter((p) => tests(p, id, sendsOn ? "isClick" : undefined));
    if (hits.length > 0) return hits.length === 1 ? hits[0]! : null;
  }
  return null;
}
