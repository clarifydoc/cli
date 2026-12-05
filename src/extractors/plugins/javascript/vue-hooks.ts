import type { Language } from "../../../types/analysis.js";
import type { PreprocessOutcome } from "../../../types/language-plugin.js";
import { parseVueSfc, blankExceptScripts } from "../../../parsers/vue-sfc.js";
import { extractSlotFunctions, extractVueFunctionProps, extractVueInteractiveElements } from "./interactive-elements.js";
import { screenSwitchFacts } from "./routes/screen-tables.js";
import { addReactiveTriggers } from "./reactive-triggers.js";
import { markTemplateCalls, withMarkupExpressions } from "./markup-expressions.js";
import { templateLoopVariables } from "./template-scopes.js";
import { addTemplateRefs } from "./template-refs.js";
import { dynamicEmitFacts, tagEventLiterals } from "./events.js";
import { boundListeners } from "./bound-listeners.js";
import { addDynamicComponents } from "./dynamic-components.js";
import { readVueDeclarations } from "./vue-declarations.js";
import { extractOptionCallbacks } from "./option-callbacks.js";
import { addDerivedLibraryMembers, derivedTemplateLocals, libraryHoldersOf, libraryObjectProps } from "./library-callbacks.js";
import { dispatchMapHoldersOf, dispatchMapProps, importedMapProps, writtenImportedBindings } from "./dispatch-map-props.js";
import { keepPropLoops, vueArrayFunctionProps, vuePassedFunctionProps } from "./prop-bindings.js";
import { escapeRegex } from "../shared/path-utils.js";

/**
 * Vue SFC preprocessing: parse the <script> block as the file's source, and
 * merge <template> data (interactive elements, component usages) back into
 * the analysis after extraction.
 */
export function vuePreprocess(
  rawSource: string,
  relativePath: string,
): PreprocessOutcome | { skip: string } | null {
  if (!relativePath.endsWith(".vue")) return null;

  const sfc = parseVueSfc(rawSource);
  // A markup-only component (no <script>) is still a component: its template
  // renders children and carries buttons, and it is a file a parent imports.
  // Skipping it hid all of that — and made a dead one impossible to report.
  // The blanked source parses as an empty program.

  const scriptsOnly = blankExceptScripts(rawSource);
  const sourceText = withMarkupExpressions(rawSource, scriptsOnly, "vue");
  return {
    // Full source with non-script blanked out, so extracted line/column numbers
    // are absolute to the .vue file (not relative to a sliced-out script).
    sourceText,
    language: sfc.scriptLang,
    embedded: true,
    postExtract(analysis, raw) {
      markTemplateCalls(analysis, scriptsOnly, sourceText);
      // A `<script setup>` SFC has no literal `export default`, but the file IS
      // a component with an implicit default export. Record it so dynamic
      // imports of the component (`import("./dlg.vue")`) and default imports
      // resolve to a real symbol in the symbol index.
      if (!analysis.exports.some((e) => e.name === "default")) {
        analysis.exports.push({ name: "default", kind: "default", line: 1 });
      }

      // `<script src="./club.ts">`: the component's script lives in that file — an import the SFC states
      // without writing one. `<template src>` and `<style src>` are path references.
      for (const tag of raw.matchAll(/<(script|template|style)\b([^>]*?)(?<![\w:@.-])src\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)')[^>]*>/gi)) {
        const src = tag[3] ?? tag[4]!;
        // A module in the project: not a URL, not a protocol-relative or absolute path.
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) continue;
        const line = raw.slice(0, tag.index).split("\n").length;
        if (tag[1]!.toLowerCase() === "script") {
          if (!analysis.imports.some((i) => i.source === src)) {
            analysis.imports.push({ source: src, specifiers: [], isDefault: false, isNamespace: false, isType: false, line });
          }
        } else (analysis.pathReferences ??= []).push(src);
      }

      // Reproduce the template's real nesting (with looped nodes marked) for
      // the screen builder — consumed uniformly across frameworks via
      // `analysis.templateTree`.
      analysis.templateTree = sfc.templateTree;

      // `defineProps` / `defineEmits` / `props:` / `emits:` / `mixins:`: what the component states about itself.
      const declared = readVueDeclarations(sfc.script ?? "");
      // `mixins: [stadiumActions]`: the mixin's methods are the component's own (`this.saveStadium()`, `@click="saveStadium"`),
      // so its import puts them in scope by bare name.
      const mixinImports = analysis.imports.filter((imp) => !imp.isType && imp.specifiers.some((n) => declared.mixins?.includes(n)));
      for (const imp of mixinImports) imp.inScope ??= { module: imp.source, transitive: true };
      if (sfc.template) {
        const elements = [
          ...extractVueInteractiveElements(sfc.template, raw),
          // `<Dialog v-bind="bindings">`: the `onConfirm` keys of a literal object are `@confirm` bindings.
          ...boundListeners(sfc.template, raw, sfc.script ?? ""),
        ];
        // A loop over one of the component's own props (`v-for="x in extra"`) runs what the parent's array holds.
        keepPropLoops(elements, declared.props);
        analysis.interactiveElements.push(...elements);
        // `:on-confirm="confirmDeletion"`: one of the script's functions handed to a child, or an `on…` callback passed on —
        // or, in a component taking on mixins, a name it leaves to them (`:on-save="saveStadium"`, the mixin's method).
        const own = new Set([...analysis.functions, ...analysis.classes.flatMap((c) => c.methods)].map((f) => f.name.split(".").pop()!));
        // Never a name the component's own script keys (`pageTitle: 'Stadium'` in `data()`): that is its data.
        const leftToMixins = (name: string) =>
          mixinImports.length > 0 && !(declared.props ?? []).includes(name) && !new RegExp(`(?:^|[^\\w$.])${escapeRegex(name)}\\s*:`).test(sfc.script ?? "");
        const functionProps = extractVueFunctionProps(sfc.template, raw, (name) => own.has(name) || /^on[A-Z]\w*$/.test(name) || leftToMixins(name));
        // `<Toolbar :extra="[{ run: archive }]" />`: the functions an array handed down holds, as `extra.run`.
        functionProps.push(...vueArrayFunctionProps(sfc.template, raw, sfc.script ?? "", (name) => own.has(name), analysis.functions.map((f) => f.name)));
        if (functionProps.length > 0) analysis.functionProps = functionProps;
        // `<Pager :table="table" />` with `const table = useVueTable({ onPaginationChange })`: the child's `table.nextPage()` runs it.
        const scriptFunctions = [...analysis.functions, ...analysis.classes.flatMap((c) => c.methods)];
        // `v-for="header in headerGroup.headers"`: what the template derives from the table, called as `header.column.toggleSorting()`.
        addDerivedLibraryMembers(scriptFunctions, derivedTemplateLocals(sfc.template, new Set(libraryHoldersOf(scriptFunctions).keys())));
        const libraries = libraryHoldersOf(scriptFunctions);
        if (libraries.size > 0) {
          const handed = libraryObjectProps(extractVueFunctionProps(sfc.template, raw, (name) => libraries.has(name)), (holder) => libraries.get(holder));
          if (handed.length > 0) analysis.functionProps = [...(analysis.functionProps ?? []), ...handed];
        }
        // `<ClubTable :actions="ACTIONS" />` with `const ACTIONS = { save: saveClub }`: the child's `actions.save()` runs it.
        const maps = dispatchMapHoldersOf(scriptFunctions, analysis.imports);
        if (maps.size > 0) {
          const handed = dispatchMapProps(extractVueFunctionProps(sfc.template, raw, (name) => maps.has(name)), (holder) => maps.get(holder));
          if (handed.length > 0) analysis.functionProps = [...(analysis.functionProps ?? []), ...handed];
        }
        // `<ClubTable :actions="clubActions" />` with `clubActions` imported: a dispatch map there, which the resolver reads.
        if (analysis.imports.length > 0) {
          const imported = writtenImportedBindings(analysis.imports);
          const handed = importedMapProps(extractVueFunctionProps(sfc.template, raw, (name) => imported.has(name) && !own.has(name) && !maps.has(name)), imported);
          if (handed.length > 0) analysis.functionProps = [...(analysis.functionProps ?? []), ...handed];
        }
        // `<slot :save="saveAll" />`: what a parent's scoped slot calls.
        const slotFunctions = extractSlotFunctions(sfc.template, raw, (name) => own.has(name));
        if (slotFunctions.length > 0) analysis.slotFunctions = slotFunctions;
        // `<HomeScreen v-show="screen === 'Home'" />`: the screen a hand-rolled router shows by key.
        const startLine = raw.slice(0, raw.indexOf(sfc.template)).split("\n").length;
        // `v-for="club in clubs"`: the loop variables a hole in the template's expressions may read a member of.
        const loops = templateLoopVariables(sfc.template, sfc.script ?? "");
        // Each loop's range is the element carrying the `v-for`: a variable of that name elsewhere is the script's.
        const lineAt = (offset: number) => startLine + (sfc.template!.slice(0, offset).match(/\n/g)?.length ?? 0);
        if (loops.length > 0) analysis.templateLoops = loops.map(({ start, end, ...l }) => ({ ...l, line: lineAt(start), endLine: lineAt(end - 1) }));
        const switches = screenSwitchFacts(sfc.template, startLine, analysis.imports, raw);
        if (switches.length > 0) analysis.routeFacts = [...(analysis.routeFacts ?? []), ...switches];
      }
      if (declared.props) analysis.declaredProps = declared.props;
      if (declared.name) analysis.componentName = declared.name;
      if (declared.emits) analysis.declaredEmits = declared.emits;
      // `$emit(btn.event)`: a child that emits by data, and the events a parent states for it.
      const dynamic = dynamicEmitFacts(raw);
      if (dynamic.lines.length > 0) analysis.dynamicEmits = dynamic.lines;
      if (dynamic.literals.length > 0) analysis.eventLiterals = dynamic.literals;
      if (dynamic.literals.length > 0 && sfc.template) {
        const byTag = tagEventLiterals(sfc.template, sfc.script ?? "");
        if (Object.keys(byTag).length > 0) analysis.eventLiteralsByTag = byTag;
      }
      // `<component :is="Map[type]" @delete="remove">`: the components the script's map names.
      if (sfc.template) addDynamicComponents(analysis, sfc.template, raw, sfc.script ?? "");
      // `userSearch.value = q` in a handler re-runs the composable built from that ref.
      addReactiveTriggers(analysis, raw);
      // `modal.open(ConfirmBox, { onConfirm: saveClub })`: callbacks the script hands a component it opens.
      const optionCallbacks = extractOptionCallbacks(blankExceptScripts(raw), analysis);
      if (optionCallbacks.length > 0) analysis.functionProps = [...(analysis.functionProps ?? []), ...optionCallbacks];
      // `:on-confirm="saveClub"`: onto `<setup>` as JSX's `onConfirm={saveClub}` — only for `<script setup>`,
      // where the handler is a free function. An Options API page's methods already are the page's; inventing
      // `<setup>` there would make a typed module local sit on it.
      const passed = vuePassedFunctionProps(analysis.functionProps ?? []);
      if (passed.length > 0 && /<script\b[^>]*\bsetup\b/i.test(raw)) {
        let setup = analysis.functions.find((f) => f.name === "<setup>");
        if (!setup) {
          setup = { name: "<setup>", params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: [], line: 1, endLine: 1 };
          analysis.functions.unshift(setup);
        }
        for (const c of passed) {
          if (!setup.calls.some((x) => x.line === c.line && x.name === c.name)) setup.calls.push(c);
        }
      }
      for (const comp of sfc.templateComponents) {
        const importSource =
          analysis.imports.find((imp) =>
            imp.specifiers.includes(comp.name),
          )?.source ?? null;
        if (!analysis.subComponents.some((sc) => sc.name === comp.name)) {
          analysis.subComponents.push({
            name: comp.name,
            importSource,
            props: comp.props,
            ...(comp.listeners ? { listeners: comp.listeners } : {}),
            line: comp.line,
          });
        }
      }
      // `<ClubForm ref="formRef">`: the names the script calls the child's methods through.
      if (sfc.template) addTemplateRefs(analysis.subComponents, sfc.template, sfc.script ?? "");
    },
  };
}

/**
 * A plain script that is itself a mixin taking on others (`export default { mixins: [baseActions] }`): the imports of
 * the mixins it names put their methods in scope by bare name, as a component's do — so a name a component leaves to
 * its mixin is found in the mixin's own mixins too.
 *
 * A mixin that lists `mixins: [base]` puts the base's imports in scope too: they are marked `inScope`, `scopeMember`
 * follows the chain three levels (the nearer definition wins) and `ImportInfo.inScope.transitive`, set where a
 * component or mixin file takes its `mixins:`, makes `inScopeMember` follow the chain, each file once, so
 * `this.saveStadium()` in a page whose mixin takes on another links to it, cycles ending.
 */
export function withMixinScope(
  outcome: PreprocessOutcome | { skip: string } | null,
  rawSource: string,
  language: Language,
  relativePath: string,
): PreprocessOutcome | { skip: string } | null {
  if (outcome && "skip" in outcome) return outcome;
  if (/\.(?:vue|svelte|astro)$/.test(relativePath) || !/\bmixins\s*:/.test(rawSource)) return outcome;
  const base: PreprocessOutcome = outcome ?? { sourceText: rawSource, language };
  return {
    ...base,
    postExtract(analysis, raw) {
      base.postExtract?.(analysis, raw);
      const taken = readVueDeclarations(raw).mixins;
      if (!taken) return;
      for (const imp of analysis.imports) {
        if (!imp.isType && imp.specifiers.some((n) => taken.includes(n))) imp.inScope ??= { module: imp.source, transitive: true };
      }
    },
  };
}
