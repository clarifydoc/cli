import { posix } from "node:path";
import { insideRoot } from "../../../core/inside-root.js";
import { readTextFile } from "../../../core/read-text-file.js";
import { isTestFile } from "../../../core/test-file-detector.js";
import type { ComponentLaunch, FileAnalysis, InteractiveElementInfo, ScreenInfo, SymbolLink } from "../../../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../../../types/language-plugin.js";
import { splitLines } from "../../shared/source-lines.js";
import { CPP_CODE } from "../shared/c-family-code.js";
import { folderOf, normalizeJoin, sharedFolders } from "../shared/path-utils.js";
import { nearestOf, readCalls, signatureOf, type Place } from "./calls.js";
import { readCSource, type CallSite, type CFunction, type CSource, type Opening, type Places } from "./c-source.js";
import { lastOf, readClasses, type ClassRef } from "./classes.js";
import type { Given, Standing } from "./flow.js";
import { includedBy, nearness, readIncludes } from "./includes.js";
import { mainCopy } from "./language.js";
import { readBoxes, SHOWS_BOX } from "./mfc-boxes.js";

/**
 * A dialog or menu and the C and C++ code around it. The script and the code share nothing but a name and the ids:
 *
 *  1. The function that opens it (`DialogBox(hInst, MAKEINTRESOURCE(DLG_SCORE), hWnd, lpProc)`, `LoadMenu`,
 *     `wc.lpszMenuName = …`) → the dialog, an `entry` link: core lists it as what starts the screen. Where the template
 *     is a parameter of the function, its callers are the ones that open: `ShowBox(DLG_SCORE, ScoreProc)`, through at
 *     most three such wrappers. Both arms of a condition open. A local opens what it was given; where a branch chose
 *     between several, each of them as `AMBIGUOUS`. A method that opens it is a wrapper like any other: a call means the
 *     one of the class its receiver has, or of the nearest base (`calls.ts`). A common dialog opens the template of its `lpTemplateName`.
 *     A program that loads a dialog itself opens the one it finds (`FindResource` with `RT_DIALOG`): as `AMBIGUOUS` where
 *     no `…Indirect` call of the function is given it. A function that hands back what it found is a wrapper too.
 *  2. The dialog → the procedure Windows hands its messages to: the call's fourth argument, a name or a variable
 *     `MakeProcInstance` filled. For a dialog the program found, that of the `…Indirect` call its handle comes to. A
 *     variable the function neither owns nor sets has what the other functions of the file give it, else those of the
 *     folder's files: one procedure answers, two or a value that cannot be read answer nothing. For a menu the
 *     `lpfnWndProc` of the class, for a common dialog its `lpfnHook`. A procedure that only hands the message on to a
 *     method of an object (`box->onMessage(message, wParam, lParam)`) stands for that method of the class the dialog was
 *     opened for, or of the variable's own class; where neither has a body for it, or the procedure reads the clicks too,
 *     the procedure answers itself.
 *  3. A button, field or menu item → the function that tests its id (`case IDM_SCORE:`, `wParam == IDOK`): the
 *     procedure, else the one function of its folder it reaches that does, two calls deep. Where no procedure is known,
 *     or none tests such an id and it goes to another window (a menu's, or a procedure that sends its clicks on),
 *     the one function with a `case` of the id that the folder's message handlers (what tests `WM_COMMAND`) reach so;
 *     not for the ids every dialog has (`IDOK`), and never the procedure of another dialog or what it alone reaches.
 *     A class of MFC (`mfc-boxes.ts`) names its dialog itself, as `IDD` or in what it hands its base, and what each control
 *     runs in its message map: `DoModal`, `Create` and `AddPage` open it, its `OnInitDialog`, else the class, answers it, and
 *     only its own map speaks for its controls. A menu item goes to the methods the maps of the other classes name for it,
 *     as `AMBIGUOUS`: which of them has the menu, only the running program knows.
 *  4. A dialog or menu → the dialogs it leads to (`ComponentLaunch`): what the function that answers it, or that runs one
 *     of its controls, opens itself or through at most three calls between. What holds at each place on the way counts
 *     (`flow.ts`): one for ids of other screens is none of this one's, one for its own ids names the control, and a
 *     constant handed to a function chooses the way there. A function of another program is followed only where a header
 *     from outside this one declares it: a library's. A menu leads on through the arms of its items alone. As sure as the
 *     weakest step; `AMBIGUOUS` where the procedure answers another dialog too and no id of this one alone is asked for.
 *
 * Which script a name means: a string in any letter case, a name as written. The script of the caller's own folder, else
 * the one sharing the most folders; two equally near decide nothing, and neither does one sharing fewer folders than
 * another script does: another program's dialog. A script counts as standing in the folder of each script that includes
 * it too (by path, else the one script of that file name). A number means only the caller's own folder. A template read
 * from a table or a call's answer opens nothing. A name that a header defines for the caller and the script alike is that
 * script's, wherever it stands. Of a dialog kept once per language, in one file or one each, the main copy has the links
 * (`mainCopy`), and says which other languages there are.
 */

/** The procedure that answers a dialog, by name, and the function that names it. */
interface Answer extends Place {
  procedure: string | null;
  /** The class of the box that opens, where a method of it does. */
  object?: ClassRef | null;
}

/** A function that opens the dialog a parameter names. */
interface Wrapper extends Place {
  /** Where the template, its type and the procedure stand among its parameters. */
  at: Places;
  /** It hands back what it found: the caller shows it. */
  isFind: boolean;
  /** What answers, where no parameter says it. */
  fixed: Answer | undefined;
  /** The class of the box, where the function opens one of its own and not of its caller's. */
  object: ClassRef | null;
  oneOfSeveral: boolean;
}

/** A place in a function where a dialog opens. */
interface Opens {
  at: number;
  resource: Resource;
  sure: boolean;
}

/** What is known on the way from a screen to a dialog. */
interface Way {
  /** The class whose object runs `place`: what it calls on itself is that class's. */
  object: ClassRef | null;
  place: Place;
  /** The controls it may have started from; null where any message may have. */
  ids: ReadonlySet<string> | null;
  /** The controls an arm on the way was not for. */
  barred: ReadonlySet<string>;
  /** An arm on the way asked for one of `ids`. */
  isAsked: boolean;
  /** What the parameters were handed. */
  given: Given;
  /** How many calls may follow. */
  left: number;
  sure: boolean;
}

/** A function that answers a dialog, and the class whose object runs it. */
interface Answering extends Place {
  object: ClassRef | null;
}

interface Resource {
  screen: ScreenInfo;
  analysis: FileAnalysis;
  line: number;
  folders: string[];
  isTest: boolean;
  /** The procedures its openers name, and whether that is certain. */
  procedures: Array<Answering & { sure: boolean; isOfClass?: boolean }>;
  /** The folders of the code that opens it. */
  openedFrom: Set<string>;
  /** The MFC classes that name it as theirs. */
  classes: ClassRef[];
}

/** The buttons every dialog has: their `case` says nothing of which dialog is meant. */
const STANDARD_ID = /^ID(?:OK|CANCEL|ABORT|RETRY|IGNORE|YES|NO|CLOSE|HELP|TRYAGAIN|CONTINUE)$/;
const nearestFolder = (from: string, folders: readonly string[], near = nearness): number => Math.max(...folders.map((f) => near(from, f)));

const isC = (a: FileAnalysis): boolean => a.language === "c" || a.language === "cpp";
const OPENS = /^(?:(?:DialogBox|CreateDialog)(?:Param)?|LoadMenu|FindResource(?:Ex)?|RegisterClass(?:Ex)?|Choose(?:Font|Color)|Get(?:Open|Save)FileName|PrintDlg|FindText|ReplaceText)[AW]?$/;
/** How many wrappers may hand a template on before the one that opens it. */
const MAX_WRAPPERS = 3;
/** How many calls may stand between the function that answers a screen and the one that opens a dialog. */
const MAX_CALLS = 3;
/** How much of the controls of all its copies a translation has at least: one may be behind by a few. */
const SAME_CONTROLS = 0.75;
const callsOneOf = (a: FileAnalysis, wanted: (name: string) => boolean): boolean =>
  a.functions.some((f) => f.calls.some((c) => wanted(c.name))) || a.classes.some((k) => k.methods.some((m) => m.calls.some((c) => wanted(c.name))));

/** The folders each script stands in: its own, and those of the scripts that include it. `written` is what each includes. */
function foldersOf(scripts: readonly FileAnalysis[], written: ReadonlyMap<FileAnalysis, readonly string[]>): Map<string, string[]> {
  const out = new Map(scripts.map((a) => [a.filePath, [folderOf(a.filePath)]]));
  const byPath = new Map(scripts.map((a) => [a.filePath.toLowerCase(), a.filePath]));
  const byFileName = new Map<string, string | null>();
  for (const a of scripts) {
    const name = posix.basename(a.filePath).toLowerCase();
    byFileName.set(name, byFileName.has(name) ? null : a.filePath);
  }
  for (const a of scripts) {
    const folder = folderOf(a.filePath);
    for (const path of written.get(a) ?? []) {
      const target = path.toLowerCase();
      const included = byPath.get(normalizeJoin(folder, target).toLowerCase()) ?? byFileName.get(posix.basename(target));
      const folders = included && included !== a.filePath ? out.get(included) : undefined;
      if (folders && !folders.includes(folder)) folders.push(folder);
    }
  }
  return out;
}

export const winresOpenersPass: ProjectPass = {
  label: "Windows dialogs and the code that opens them",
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
    const written = new Map<FileAnalysis, readonly string[]>();
    for (const a of scripts) written.set(a, includedBy((await read(a)) ?? ""));
    const folders = foldersOf(scripts, written);
    const byName = new Map<string, Resource[]>();
    const resources: Resource[] = [];
    for (const analysis of scripts) {
      for (const screen of analysis.screens ?? []) {
        delete screen.otherLanguages;
        const line = analysis.functions.find((f) => f.name === screen.name)?.line ?? 1;
        const resource: Resource = {
          screen, analysis, line, folders: folders.get(analysis.filePath)!, isTest: isTestFile(analysis.filePath, analysis.language), procedures: [], openedFrom: new Set(), classes: [],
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
    for (const a of cFiles) {
      const list = cByFolder.get(folderOf(a.filePath));
      if (list) list.push(a);
      else cByFolder.set(folderOf(a.filePath), [a]);
    }
    const includes = readIncludes(cFiles, scripts, written);
    const classes = readClasses(cFiles, includes);
    const calls = readCalls(cFiles, classes, sourceOf);
    const { called, methodOf, classOf } = calls;

    const links: SymbolLink[] = [];
    const seen = new Set<string>();
    const link = (l: Omit<SymbolLink, "strategy" | "relation">): void => {
      const key = `${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.targetFile}\0${l.targetSymbol}`;
      if (seen.has(key)) return;
      seen.add(key);
      links.push({ ...l, strategy: "unique-global", relation: "calls" });
    };

    /** The function that answers: the one named, else what a variable of the file or the program is given. */
    const answering = async (answer: Answer): Promise<Answering | null> => {
      const procedure = await procedureOf(answer);
      if (!procedure) return null;
      const { source, fn } = procedure;
      const own = classOf(procedure);
      /** The object is one of `cls`: the opener's, or the procedure's, where that is one. */
      const objectAs = (cls: ClassRef): ClassRef => [answer.object, own].find((c) => c && classes.isA(c, cls)) ?? cls;
      const object = own && objectAs(own);
      // A static procedure that asks the box itself: `box->onMessage(message, wParam, lParam)`.
      const handed = source.handsMessagesTo(fn);
      if (handed) {
        const receiver = handed.callee.split(".").slice(0, -1);
        const stated = calls.objectOf(receiver, procedure, handed.line);
        // What `box` is, a cast says that is not read; one of the file's or the program's is another object.
        const isOwn = receiver[0] === "?" || source.owns(receiver[0]!, fn);
        const box = stated ? objectAs(stated.cls) : isOwn ? object : null;
        const method = box && (await methodOf(box, lastOf(handed.callee), handed.args));
        if (method) return { ...method, object: box };
      }
      return { ...procedure, object };
    };
    const procedureOf = async ({ procedure, source, fn }: Answer): Promise<Place | null> => {
      if (!procedure) return null;
      // A parameter or a local is no function, whatever it is called.
      if (source.owns(procedure, fn)) return null;
      const named = await called(procedure, { source, fn }, PROCEDURE);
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
      for (const setter of setters.map((s) => ({ ...s, at: { ...OUTSIDE } }))) {
        for (const name of setter.procedures) {
          const place = name === null ? null : await called(name, { source: setter.source, fn: setter.at }, PROCEDURE);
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

    /** A function a call may mean: one in a folder farther away than the caller's own script is another program's. */
    const isOfProgram = (called: FileAnalysis, caller: FileAnalysis): boolean =>
      called === caller || sharedFolders(folderOf(caller.filePath), folderOf(called.filePath)) >= mostShared(caller);

    const declared = new Map<string, Promise<ReadonlySet<string>>>();
    /** The names a header declares as functions; what it defines as a macro is none. */
    const declaredIn = (header: FileAnalysis): Promise<ReadonlySet<string>> => {
      let known = declared.get(header.filePath);
      if (!known) {
        known = read(header).then((text) => {
          const names = new Set<string>();
          let isDirective = false;
          for (const line of CPP_CODE.codeLines(splitLines(text ?? ""))) {
            isDirective ||= line.trimStart().startsWith("#");
            if (!isDirective) for (const [name] of line.matchAll(/\b[A-Za-z_]\w*(?=[ \t]*\()/g)) names.add(name);
            isDirective &&= line.trimEnd().endsWith("\\");
          }
          return names;
        });
        declared.set(header.filePath, known);
      }
      return known;
    };
    const libraries = new Map<string, readonly FileAnalysis[]>();
    /** The headers from outside its program that a file includes, itself or through others. */
    const librariesOf = (file: FileAnalysis): readonly FileAnalysis[] => {
      let known = libraries.get(file.filePath);
      if (!known) libraries.set(file.filePath, (known = [...includes.of(file)].filter((h) => !isOfProgram(h, file))));
      return known;
    };
    /** Another program's function is this one's too where a header of a library declares it. */
    const isFromLibrary = async (name: string, caller: FileAnalysis): Promise<boolean> => {
      for (const header of librariesOf(caller)) if ((await declaredIn(header)).has(name)) return true;
      return false;
    };

    const defines = new Map<FileAnalysis, Promise<ReadonlySet<string>>>();
    /** The names a header defines as macros: the ids among them. */
    const definedIn = (header: FileAnalysis): Promise<ReadonlySet<string>> => {
      let known = defines.get(header);
      if (!known) {
        known = read(header).then((text) => new Set([...(text ?? "").matchAll(/^[ \t]*#[ \t]*define[ \t]+(\w+)/gm)].map((m) => m[1]!)));
        defines.set(header, known);
      }
      return known;
    };
    /** The dialog or menu that a name means in `files`, the first of which is the caller. */
    const resourceNamed = async (
      name: string, type: "Dialog" | "Menu", files: readonly FileAnalysis[], quoted = false,
    ): Promise<{ hit: Resource; sure: boolean } | null> => {
      const file = files[0]!;
      const from = folderOf(file.filePath);
      const isTest = isTestFile(file.filePath, file.language);
      const isNumber = /^\d+$/.test(name);
      const named = (byName.get(`${type} ${name.toLowerCase()}`) ?? []).filter(
        (r) =>
          r.analysis.projectId === file.projectId && (isTest || !r.isTest) &&
          (quoted || r.screen.name.replace(/\.menu$/, "") === name) && (!isNumber || r.folders.includes(from)),
      );
      if (named.length === 0) return null;
      const withId: Resource[] = [];
      if (!quoted && !isNumber) {
        const seen = new Set(files.flatMap((f) => [...includes.of(f)]));
        for (const r of named) {
          for (const header of includes.ofScript(r.analysis)) {
            if (!seen.has(header) || !(await definedIn(header)).has(name)) continue;
            withId.push(r);
            break;
          }
        }
      }
      const { hits, near } = nearestOf(withId.length > 0 ? withId : named, (r) => nearestFolder(from, r.folders));
      const isCopy = hits.length > 1 && areCopies(hits, withId.length > 0);
      if (hits.length > 1 && !isCopy) return null;
      const hit = isCopy ? mainCopy(hits) : hits[0]!;
      if (withId.length === 0 && nearestFolder(from, hit.folders, sharedFolders) < mostShared(file)) return null;
      if (isCopy) hit.screen.otherLanguages = hits.filter((r) => r !== hit).map((r) => r.screen.language ?? "neutral").sort();
      return { hit, sure: isCopy || near === Number.MAX_SAFE_INTEGER || named.length === 1 };
    };

    const opens = new Map<CFunction, Opens[]>();
    const opensAt = (fn: CFunction, at: number, resource: Resource, sure: boolean): void => {
      const places = opens.get(fn) ?? [];
      places.push({ at, resource, sure });
      opens.set(fn, places);
    };
    /** `fixed` is what answers where the wrapper it calls says so itself. */
    const open = async (o: Opening, source: CSource, type: "Dialog" | "Menu", fixed?: Answer, isOnlyAnswer = true): Promise<void> => {
      const { file } = source;
      const found = await resourceNamed(o.resource, type, [file], o.quoted);
      if (!found) return;
      const { screen, analysis, line } = found.hit;
      const sure = !o.oneOfSeveral && !o.isOnlyFound && found.sure;
      link({
        sourceFile: file.filePath, sourceSymbol: o.in.symbol, sourceLine: o.line, callName: o.callName,
        targetFile: analysis.filePath, targetSymbol: screen.name, targetLine: line,
        confidence: sure ? "INFERRED" : "AMBIGUOUS", entry: true,
      });
      found.hit.openedFrom.add(folderOf(file.filePath));
      if (type === "Dialog") opensAt(o.in, o.at, found.hit, sure);
      const answer = await answering(fixed ?? { procedure: o.procedure, source, fn: o.in, object: classOf({ source, fn: o.in }) });
      if (!answer) return;
      const isSure = sure && isOnlyAnswer;
      const same = found.hit.procedures.find((p) => p.fn === answer.fn);
      if (same) same.sure ||= isSure;
      else found.hit.procedures.push({ ...answer, sure: isSure });
      link({
        sourceFile: analysis.filePath, sourceSymbol: screen.name, sourceLine: line, callName: answer.fn.name,
        targetFile: answer.source.file.filePath, targetSymbol: answer.fn.symbol, targetLine: answer.fn.line,
        confidence: isSure ? "INFERRED" : "AMBIGUOUS",
      });
    };

    // 1 and 2: the code that opens a dialog or menu, and the procedure it names.
    let wrappers = new Map<string, Wrapper[]>();
    const known = new Set<string>();
    /** A function that hands its parameter on is a wrapper: its callers open. One seen before, as in a circle, ends there. */
    const handOn = (o: Opening, source: CSource, into: Map<string, Wrapper[]>, fixed?: Answer, object: ClassRef | null = null): void => {
      const at = o.passedOn!;
      const answer = fixed ?? (at.procedure < 0 && !o.isOnlyFound ? { procedure: o.procedure, source, fn: o.in } : undefined);
      const key = `${source.file.filePath}\0${o.in.symbol}\0${at.resource}\0${at.type}\0${at.procedure}\0${o.isOnlyFound}\0${answer?.source.file.filePath}\0${answer?.procedure}\0${object?.file.filePath}\0${object?.cls.name}`;
      if (known.has(key)) return;
      known.add(key);
      const list = into.get(o.in.name);
      const wrapper = { source, fn: o.in, object, at, isFind: o.isOnlyFound, fixed: answer, oneOfSeveral: o.oneOfSeveral };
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
    const throughWrappers = new Map<string, Array<{ o: Opening; source: CSource; fixed: Answer }>>();
    /** What answers where a call leaves the procedure out: the default that the class states for it. */
    const defaulted = async ({ source, fn, at }: Wrapper): Promise<Answer | undefined> => {
      const own = classOf({ source, fn });
      for (const { file, cls } of own ? classes.parts(own) : []) {
        const procedure = (await sourceOf(file))?.defaultOf(fn.name, fn.params.length, at.procedure, cls);
        if (procedure) return { procedure, source, fn };
      }
      return undefined;
    };
    for (let depth = 0; depth < MAX_WRAPPERS && wrappers.size > 0; depth++) {
      const outer = new Map<string, Wrapper[]>();
      for (const a of cFiles) {
        const names = new Set<string>();
        callsOneOf(a, (name) => (wrappers.has(lastOf(name)) && names.add(lastOf(name)), false));
        for (const name of names) {
          const source = await sourceOf(a);
          if (!source) continue;
          for (const wrapper of wrappers.get(name)!) {
            for (const call of source.callsOf(name, wrapper.at, wrapper.isFind)) {
              const target = call.callee === null ? null : await called(call.callee, { source, fn: call.in }, source.siteAt(call.at));
              // Two arms of an `#if` may each hold the function.
              if (target?.source !== wrapper.source || target.fn.symbol !== wrapper.fn.symbol) continue;
              if (target.source.file.language !== "c" && signatureOf(target.fn) !== signatureOf(wrapper.fn)) continue;
              const object = wrapper.object ?? (target.isOnThis && call.passedOn ? null : target.object);
              const o = { ...call, oneOfSeveral: call.oneOfSeveral || wrapper.oneOfSeveral };
              const fixed = wrapper.fixed ?? (call.isDefaulted ? await defaulted(wrapper) : undefined);
              if (o.passedOn) handOn(o, source, outer, fixed, object);
              else {
                const key = `${source.file.filePath}\0${o.in.symbol}\0${o.line}\0${o.callName}\0${o.resource}`;
                const way = { o, source, fixed: { ...(fixed ?? { procedure: o.procedure, source, fn: o.in }), object } };
                const same = throughWrappers.get(key);
                if (same) same.push(way);
                else throughWrappers.set(key, [way]);
              }
            }
          }
        }
      }
      wrappers = outer;
    }
    for (const ways of throughWrappers.values()) {
      const answers = new Set(ways.map((w) => w.fixed.procedure).filter((name) => name !== null));
      for (const { o, source, fixed } of ways) await open(o, source, "Dialog", fixed, answers.size < 2);
    }

    // The classes of MFC: the dialog each names as its own, and the calls that show one.
    const mfc = await readBoxes<Resource>({ cFiles, classes, calls, sourceOf, dialogNamed: (name, files) => resourceNamed(name, "Dialog", files) });
    for (const { of, resource } of mfc.boxes) resource.classes.push(of);
    for (const { of, resource, sure } of mfc.boxes) {
      const isSure = sure && resource.classes.length === 1;
      const start = await methodOf(of, "OnInitDialog", 0);
      if (start) resource.procedures.push({ ...start, object: of, sure: isSure, isOfClass: true });
      link({
        sourceFile: resource.analysis.filePath, sourceSymbol: resource.screen.name, sourceLine: resource.line, callName: start?.fn.name ?? of.cls.name,
        targetFile: start?.source.file.filePath ?? of.file.filePath, targetSymbol: start?.fn.symbol ?? of.cls.name, targetLine: start?.fn.line ?? of.cls.line,
        confidence: isSure ? "INFERRED" : "AMBIGUOUS",
      });
    }
    for (const a of mfc.boxes.length > 0 ? cFiles : []) {
      if (a.language !== "cpp" || !callsOneOf(a, (name) => SHOWS_BOX.test(name))) continue;
      const source = await sourceOf(a);
      for (const { fn, at, callee, box } of source ? mfc.shown(source) : []) {
        const { screen, analysis, line } = box.resource;
        link({
          sourceFile: a.filePath, sourceSymbol: fn.symbol, sourceLine: source!.lineAt(at), callName: callee,
          targetFile: analysis.filePath, targetSymbol: screen.name, targetLine: line, confidence: box.sure ? "INFERRED" : "AMBIGUOUS", entry: true,
        });
        box.resource.openedFrom.add(folderOf(a.filePath));
        opensAt(fn, at, box.resource, box.sure);
      }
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
            const to = await called(name, { source, fn });
            if (!to || visited.has(to.fn) || folderOf(to.source.file.filePath) !== folderOf(source.file.filePath)) continue;
            visited.add(to.fn);
            next.push(to);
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
    /** The controls of a screen by id, and what runs each. */
    const controls = new Map<Resource, Map<string, InteractiveElementInfo>>();
    const running: Array<{ r: Resource; id: string; place: Answering; sure: boolean; isMapped: boolean }> = [];
    for (const r of resources) {
      const ids = new Map<string, InteractiveElementInfo>();
      controls.set(r, ids);
      const elements = (r.analysis.interactiveElements ?? []).filter((e) => e.handler?.startsWith(`${r.screen.name}.`));
      for (const e of elements) {
        const id = e.handler!.slice(r.screen.name.length + 1);
        if (!/^[A-Za-z_]\w*$/.test(id)) continue;
        if (!ids.has(id)) ids.set(id, e);
        const answers = new Map<CFunction, { source: CSource; object?: ClassRef | null; sure: boolean; isKnown?: boolean; isMapped?: boolean }>();
        for (const of of r.classes) for (const p of await mfc.running(of, id)) answers.set(p.fn, { source: p.source, object: of, sure: r.classes.length === 1, isKnown: true, isMapped: true });
        if (r.screen.formType === "Menu" && !STANDARD_ID.test(id)) {
          const own: Place[] = [];
          for (const p of await mfc.commands(id)) if ((await resourceNamed(r.screen.name.replace(/\.menu$/, ""), "Menu", [p.source.file]))?.hit === r) own.push(p);
          if (own.length === 1) answers.set(own[0]!.fn, { source: own[0]!.source, sure: false, isMapped: true });
        }
        for (const p of r.procedures) {
          if (p.isOfClass) continue;
          const hit = tested(await reachedFrom(p), id, p.source.sendsOn(p.fn));
          const its = hit && classOf(hit);
          if (hit) answers.set(hit.fn, { source: hit.source, object: its && p.object && classes.isA(p.object, its) ? p.object : its, sure: true, isKnown: p.sure || answers.get(hit.fn)?.isKnown });
        }
        // A window passes on the menu commands it does not know, to a window inside it; a dialog where its procedure says so.
        const isPassedOn = answers.size === 0 && (r.screen.formType === "Menu" || r.procedures.some((p) => p.source.sendsOn(p.fn)));
        if ((r.procedures.length === 0 || isPassedOn) && r.classes.length === 0 && answers.size === 0 && !STANDARD_ID.test(id)) {
          const cases = new Map<CFunction, CSource>();
          for (const folder of r.openedFrom.size > 0 ? r.openedFrom : r.folders) {
            for (const handler of await handlersIn(folder)) {
              if (answersAnother(handler.fn, r)) continue;
              for (const level of await reachedFrom(handler)) for (const p of level) if (tests(p, id, "isCase") && !answersAnother(p.fn, r)) cases.set(p.fn, p.source);
            }
          }
          if (cases.size === 1) for (const [fn, source] of cases) answers.set(fn, { source, sure: false });
        }
        for (const [fn, { source, object, sure, isKnown, isMapped }] of answers) {
          running.push({ r, id, place: { source, fn, object: object ?? classOf({ source, fn }) }, sure: sure && !!isKnown, isMapped: !!isMapped });
          link({
            sourceFile: r.analysis.filePath, sourceSymbol: "<component>", sourceLine: e.line, callName: e.handler!,
            targetFile: source.file.filePath, targetSymbol: fn.symbol, targetLine: fn.line, confidence: sure ? "INFERRED" : "AMBIGUOUS",
          });
        }
      }
    }
    // 4: the dialogs a screen leads to.
    const leads = async (): Promise<ComponentLaunch[]> => {
      const allIds = new Set([...controls.values()].flatMap((ids) => [...ids.keys()]));
      /** By how many calls away: the names of the functions that come to an opening, so that no other call is followed. */
      const leading: Array<Set<string>> = [new Set([...opens.keys()].map((fn) => fn.name))];
      for (let away = 1; away <= MAX_CALLS; away++) {
        const names = new Set(leading[away - 1]);
        for (const a of cFiles) {
          for (const f of [...a.functions, ...a.classes.flatMap((k) => k.methods)]) if (f.calls.some((c) => leading[away - 1]!.has(lastOf(c.name)))) names.add(f.name);
        }
        leading.push(names);
      }
      const answered = new Map<CFunction, Resource[]>();
      for (const r of resources) {
        if (r.screen.formType === "Dialog") for (const p of r.procedures) answered.set(p.fn, [...(answered.get(p.fn) ?? []), r]);
      }
      const out = new Map<string, ComponentLaunch>();
      const walk = async (r: Resource, others: readonly Resource[], way: Way, path: readonly CFunction[]): Promise<void> => {
        const { source, fn } = way.place;
        const run = source.runOf(fn, way.given);
        for (const o of opens.get(fn) ?? []) {
          const here = narrowed(way, run.at(o.at), controls.get(r)!, allIds);
          if (!here || o.resource === r || (here.ids && !here.isAsked)) continue;
          for (const id of here.ids ?? [null]) {
            const sure = here.sure && o.sure && others.every((other) => id !== null && !controls.get(other)!.has(id));
            const key = `${r.analysis.filePath}\0${r.screen.name}\0${o.resource.analysis.filePath}\0${o.resource.screen.name}\0${id}`;
            if (out.has(key) && (!sure || !out.get(key)!.confidence)) continue;
            out.set(key, {
              sourceFile: r.analysis.filePath, sourceSymbol: r.screen.name, targetFile: o.resource.analysis.filePath, launcher: id ?? fn.name,
              line: (id !== null && controls.get(r)!.get(id)!.line) || r.line, sourceScreen: r.screen.name, targetScreen: o.resource.screen.name,
              ...(sure ? {} : { confidence: "AMBIGUOUS" as const }),
            });
          }
        }
        if (way.left === 0) return;
        for (const name of new Set(fn.calls)) {
          if (!leading[way.left - 1]!.has(lastOf(name)) || source.owns(name, fn)) continue;
          for (const { at, args } of source.callsIn(fn, name)) {
            const to = await runs(name, way, { line: source.lineAt(at), args: args.length });
            if (!to || path.includes(to.fn)) continue;
            if (!isOfProgram(to.source.file, source.file) && !(await isFromLibrary(lastOf(name), source.file))) continue;
            const here = narrowed(way, run.at(at), controls.get(r)!, allIds);
            if (!here) continue;
            const given = new Map<string, string | null>();
            to.fn.params.forEach((param, i) => {
              const value = args[i] ? run.handed(args[i].from, args[i].to) : null;
              if (value !== undefined) given.set(param, value);
            });
            await walk(r, others, { ...way, ...here, place: to, object: to.object, given, left: way.left - 1 }, [...path, to.fn]);
          }
        }
      };
      /** The function a call on the way runs: of a method the object's own class has another body for, that one. */
      const runs = async (name: string, { place, object }: Way, site: CallSite): Promise<Answering | null> => {
        const to = await called(name, place, site);
        if (!to?.isOnThis || !object || !to.object || !classes.isA(object, to.object)) return to;
        // `BaseBox::open()` is the base's, whatever the object is.
        const isVirtual = /^(?:this\.)?\w+$/.test(name);
        return { ...((isVirtual && (await methodOf(object, lastOf(name), site.args))) || to), object };
      };
      const start = { barred: new Set<string>(), given: new Map<string, string | null>(), left: MAX_CALLS };
      /** The other dialogs a procedure of this one answers. */
      const othersOf = (r: Resource): Resource[] => [...new Set(r.procedures.flatMap((p) => answered.get(p.fn) ?? []))].filter((other) => other !== r);
      for (const r of resources) {
        if (r.screen.formType !== "Dialog") continue;
        const others = othersOf(r);
        for (const p of r.procedures) await walk(r, others, { ...start, place: p, object: p.object, ids: null, isAsked: false, sure: p.sure }, [p.fn]);
      }
      // The controls that one function runs go together: each arm in it is for some of them.
      const together = new Map<Resource, Map<string, { place: Answering; sure: boolean; isMapped: boolean; ids: Set<string> }>>();
      for (const { r, id, place, sure, isMapped } of running) {
        const by = together.get(r) ?? new Map<string, { place: Answering; sure: boolean; isMapped: boolean; ids: Set<string> }>();
        together.set(r, by);
        const key = `${place.source.file.filePath}\0${place.fn.symbol}\0${place.fn.line}\0${sure}\0${isMapped}`;
        const same = by.get(key);
        if (same) same.ids.add(id);
        else by.set(key, { place, sure, isMapped, ids: new Set([id]) });
      }
      for (const [r, by] of together) {
        const others = othersOf(r);
        // A message map has asked for the control already.
        for (const { place, sure, isMapped, ids } of by.values()) await walk(r, others, { ...start, place, object: place.object, ids, isAsked: isMapped, sure }, [place.fn]);
      }
      return [...out.values()];
    };
    ctx.pendingLinks?.push(...links);
    ctx.launches?.push(...(await leads()));
    return links.length;
  },
};

/** A name that stands for a dialog procedure: of overloads the one with its four parameters. */
const PROCEDURE = { args: 4 };

/** Where a value is given outside every function: a name there is no variable of one. */
const OUTSIDE: CFunction = { symbol: "", name: "", owner: null, params: [], types: new Map(), line: 0, endLine: 0, calls: [] };

/**
 * The dialogs of one name are one dialog kept once per language: no two of one language, at most one without, and one
 * program's, which a shared header of the id shows (`shareId`), or a script that includes them or stands beside them. Two
 * programs may each have a `DLG_ABOUT` too: a translation has the controls of the original.
 */
function areCopies(hits: readonly Resource[], shareId: boolean): boolean {
  if (new Set(hits.map((r) => r.screen.language)).size < hits.length) return false;
  const ids = hits.map((r) => new Set((r.analysis.interactiveElements ?? []).filter((e) => e.handler?.startsWith(`${r.screen.name}.`)).map((e) => e.handler!.slice(r.screen.name.length + 1))));
  const all = new Set(ids.flatMap((of) => [...of]));
  // One that has only an OK button is like any other: each has to say that it is a translation.
  if (![...all].some((id) => !STANDARD_ID.test(id)) && hits.some((r) => !r.screen.language)) return false;
  if (ids.some((of) => of.size < all.size * SAME_CONTROLS)) return false;
  return shareId || hits[0]!.folders.some((folder) => hits.every((r) => r.folders.includes(folder)));
}

/** `way` at a place where `standing` holds; null where it cannot run, or runs for other screens' ids. */
function narrowed(
  way: Way, standing: Standing | null, own: ReadonlyMap<string, unknown>, all: ReadonlySet<string>,
): Pick<Way, "ids" | "barred" | "isAsked" | "sure"> | null {
  if (!standing) return null;
  let { ids, isAsked } = way;
  const barred = new Set(way.barred);
  for (const fact of standing.facts) if (fact.not) for (const id of fact.ids) barred.add(id);
  for (const fact of standing.facts) {
    if (fact.not) continue;
    // A message or a state (`WM_COMMAND`) is no control: it says nothing of where the click came from.
    const asked = [...fact.ids].filter((id) => all.has(id));
    if (asked.length === 0) continue;
    ids = new Set(asked.filter((id) => (ids ? ids.has(id) : own.has(id))));
    isAsked = true;
  }
  if (ids && barred.size > 0) ids = new Set([...ids].filter((id) => !barred.has(id)));
  return ids?.size === 0 ? null : { ids, barred, isAsked, sure: way.sure && !standing.isUnsure };
}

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
