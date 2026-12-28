//! Functions that a name means through a namespace: `league::util::wash(kit)`, `League\Utils\format()`, or a bare name that a
//! namespace around the caller, a `using` or an import puts in scope.

use super::memo::{NamespaceImports, NamespacedFunctions};
use crate::basics::names::outward_names;
use crate::basics::overloads::accepts_count;
use crate::calls::NamespaceCall;
use crate::imports::Defined;
use crate::members::owner_path::in_library_namespace;
use crate::tables::Rest;
use crate::{Cx, Link, Res, SymbolDef, Told};
use js_regex::js_regex;
use link_api::Text;
use model::{says, Confidence, FileAnalysis, FileId, FunctionInfo, Id, Language, Model, SymbolLinkStrategy};

/// The function that a namespace lookup names (`NamespacedHit`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct NamespacedHit {
    pub hit: Defined,
    /// Definitions of other files take the call as well.
    pub contested: bool,
}

impl From<Defined> for NamespacedHit {
    fn from(hit: Defined) -> Self {
        NamespacedHit { hit, contested: false }
    }
}

/// Whether something of the file says that it stands in a namespace.
fn states_a_namespace(file: &FileAnalysis, model: &Model) -> bool {
    says(file.declared_namespace) || file.functions.of(model).iter().any(|function| says(function.namespace(model)))
}

/// The path without the mark that it begins at the top (`::league::wash`).
fn from_the_top(path: &str) -> &str {
    path.strip_prefix("::").unwrap_or(path)
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The one function that a name with its namespace means, among the files of the caller's language, where that has namespaces.
    /// The first of `names` that any function has decides. Two definitions of one name decide nothing, unless they are overloads that
    /// the call tells apart.
    ///
    /// `through_usings`: for a name that no function has, the using-declaration counts that brings it into its namespace. With `call`,
    /// the functions count as well that the file of the caller keeps to itself, and so does the number of arguments.
    // port: src/core/symbol-linker.ts#namespacedFunction@92080ed788f0
    pub(crate) fn namespaced_function(self, file: FileId, names: &[String], through_usings: bool, call: Option<NamespaceCall>) -> Res<Option<NamespacedHit>> {
        let language = self.run.language_of(file);
        let index = self.namespaced_functions();
        for name in names {
            let key = self.namespace_key(language, name);
            let shared = index.shared.get(&(language, key)).map_or(&[][..], Vec::as_slice);
            let own = call.and_then(|_| index.of_file.get(&(file, key))).map_or(&[][..], Vec::as_slice);
            match (shared, own) {
                ([], []) => {}
                ([hit], []) | ([], [hit]) => return Ok(Some((*hit).into())),
                (hits, []) | ([], hits) => return self.one_of_several(file, hits, call),
                _ => return self.one_of_several(file, &[shared, own].concat(), call),
            }
            if through_usings {
                match self.reexported_function(file, key)? {
                    Told::Is(hit) => return Ok(Some(hit)),
                    Told::Nothing => return Ok(None),
                    Told::Unsaid => {}
                }
            }
        }
        Ok(None)
    }

    fn one_of_several(self, file: FileId, hits: &[Defined], call: Option<NamespaceCall>) -> Res<Option<NamespacedHit>> {
        Ok(match (self.one_file_overloads(hits), call) {
            (Some(hit), _) => Some(hit.into()),
            (None, Some(call)) => self.accepting_overload(file, hits, call),
            (None, None) => None,
        })
    }

    /// The functions of every file of a language in which something stands in a namespace.
    fn namespaced_functions(self) -> &'r NamespacedFunctions {
        self.caches.rules.modules.namespaced_functions.get_or_init(|| {
            let (run, model) = (self.run, self.run.model());
            let mut index = NamespacedFunctions::default();
            let mut languages: Vec<Language> = Vec::new();
            for file in run.files() {
                if !languages.contains(&file.language) && states_a_namespace(file, model) {
                    languages.push(file.language);
                }
            }
            for file in run.files().iter().filter(|file| languages.contains(&file.language)) {
                for function in file.functions.of(model) {
                    self.add_namespaced(&mut index, file, function);
                }
            }
            index
        })
    }

    fn add_namespaced(self, index: &mut NamespacedFunctions, file: &FileAnalysis, function: &FunctionInfo) {
        let (run, model) = (self.run, self.run.model());
        let (id, language, name) = (file.file_path, file.language, run.text(function.name));
        if name == "<setup>" || name.contains('.') {
            return;
        }
        let Some(def) = self.tables.symbols.get(id, function.name.into()) else { return };
        let namespace = function.namespace(model);
        let scope = namespace.or(function.scope_namespace(model));
        let named = says(namespace);
        // A function that the language keeps to its file (a `static` one of C, one of an anonymous namespace) is found by the calls
        // of that file alone.
        let local = if named { !function.is_exported } else { says(function.scope_namespace(model)) };
        if local {
            let path = [scope.map_or("", |space| run.text(space)), "\\", name].concat();
            index.of_file.entry((id, self.namespace_key(language, &path))).or_default().push(self.on_its_line(id, *def, function));
        }
        if local && named {
            return;
        }
        let mut add = |space: &str, hit: Defined| {
            let key = self.namespace_key(language, &if space.is_empty() { name.to_owned() } else { [space, "\\", name].concat() });
            index.shared.entry((language, key)).or_default().push(hit);
        };
        let space = namespace.or(file.declared_namespace).map_or("", |space| run.text(space));
        if !named {
            return add(space, Defined::of(id, *def));
        }
        let hit = self.on_its_line(id, *def, function);
        add(space, hit);
        // A function of an inline namespace (`league::v2::wash`) is also one of the namespace around it.
        let outer = self.without_inline_namespaces(language, space);
        if outer != space {
            add(&outer, hit);
        }
    }

    /// The definition for one function. The index holds a single one for a name, and a namesake in another namespace of the file has
    /// lines of its own.
    fn on_its_line(self, file: FileId, def: SymbolDef, function: &FunctionInfo) -> Defined {
        if def.line == function.line {
            return Defined::of(file, def);
        }
        let rest = Rest { end_line: function.end_line, ..self.rest_of(def).clone() };
        Defined::of(file, self.changed_definition((def.name, function.line, def.flags), rest))
    }

    /// Every function that has the name with its namespace, in whatever file; none that a file keeps to itself.
    pub(crate) fn functions_by_namespace(self, language: Language, name: &str) -> &'r [Defined] {
        self.namespaced_functions().shared.get(&(language, self.namespace_key(language, name))).map_or(&[], Vec::as_slice)
    }

    /// Whether a function of the language has one of the names with their namespace, in however many files.
    // port: src/core/symbol-linker.ts#namespacedFunctionNamed@1b8edee1bde7
    pub(super) fn namespaced_function_named(self, language: Language, names: &[String]) -> bool {
        names.iter().any(|name| !self.functions_by_namespace(language, name).is_empty())
    }

    /// The function that an import names by its namespace (`use function League\Utils\format`), wherever its file sits. Nothing where
    /// `found`, the file that the end of the path led to, has functions in namespaces and not this one in this namespace, however many
    /// other files do. Unsaid where the source is no such path or nothing here decides.
    // port: src/core/symbol-linker.ts#importedNamespacedFunction@60c177992c54
    pub(crate) fn imported_namespaced_function(self, file: FileId, source: Text, found: Option<FileId>) -> Res<Told<Defined>> {
        let (run, language) = (self.run, self.run.language_of(file));
        let source = run.texts.get(source);
        if !source.contains('\\') {
            return Ok(Told::Unsaid);
        }
        let qualified = source.strip_prefix('\\').unwrap_or(source);
        if let Some(NamespacedHit { hit, .. }) = self.namespaced_function(file, &[qualified.to_owned()], false, None)? {
            return Ok(Told::Is(hit));
        }
        let Some(found) = found.filter(|found| states_a_namespace(run.analysis(*found), run.model())) else { return Ok(Told::Unsaid) };
        let declares_it = self.functions_by_namespace(language, qualified).iter().any(|hit| hit.file == found);
        Ok(if declares_it { Told::Unsaid } else { Told::Nothing })
    }

    /// Several definitions of one name in one file are its overloads, and the arguments of the call pick among them later. The one that
    /// the index holds stands for them. None where they stand in several files.
    // port: src/core/symbol-linker.ts#oneFileOverloads@88b58063c50f
    fn one_file_overloads(self, hits: &[Defined]) -> Option<Defined> {
        let first = *hits.first()?;
        if hits.iter().any(|hit| hit.file != first.file) {
            return None;
        }
        let indexed = self.tables.symbols.get(first.file, first.def.name);
        Some(hits.iter().find(|hit| Some(&hit.def) == indexed).copied().unwrap_or(first))
    }

    /// The definition that takes as many arguments as the call has, where they stand in several files. Where those of several files do,
    /// it is that of the caller's file, though not for certain. None where it has none, where the number is not known or where the
    /// language has no overloads.
    // port: src/core/symbol-linker.ts#acceptingOverload@d5a50fcc801c
    fn accepting_overload(self, file: FileId, hits: &[Defined], call: NamespaceCall) -> Option<NamespacedHit> {
        let (run, model) = (self.run, self.run.model());
        let count = call.arg_count?;
        if run.call_facts(run.language_of(file)).is_some_and(|calls| calls.no_overloads == Some(true)) {
            return None;
        }
        let takes = |function: Id<FunctionInfo>| accepts_count(model, function.of(model), count);
        let mut accepting: Vec<Defined> = hits.iter().filter(|hit| self.function_at(hit.file, hit.def).is_some_and(takes)).copied().collect();
        if let Some(one) = self.one_file_overloads(&accepting) {
            return Some(one.into());
        }
        accepting.retain(|hit| hit.file == file);
        Some(NamespacedHit { hit: self.one_file_overloads(&accepting)?, contested: true })
    }

    /// The function that a using-declaration brings into its namespace: `using detail::rank;` in `namespace league` makes `league::rank`
    /// the function `league::detail::rank`. `key` is the name as [`namespace_key`](Self::namespace_key) folds it. Unsaid where no
    /// declaration does so. Nothing where the target is in no file or several declarations have different ones.
    // port: src/core/symbol-linker.ts#reexportedFunction@0fb25b6361d8
    fn reexported_function(self, file: FileId, key: Text) -> Res<Told<NamespacedHit>> {
        let Some(declarations) = self.reexports().get(&(self.run.language_of(file), key)) else { return Ok(Told::Unsaid) };
        let mut found: Option<NamespacedHit> = None;
        for (source, declared_in) in declarations {
            let Some(target) = self.using_target(file, *source, *declared_in)? else { continue };
            if found.is_some_and(|found| found.hit.file != target.hit.file || found.hit.def.line != target.hit.def.line) {
                return Ok(Told::Nothing);
            }
            found = Some(target);
        }
        Ok(Told::or_nothing(found))
    }

    /// The function that a using-declaration in a namespace names: its path read from that namespace outwards, or as it is written where
    /// it begins at the top. A using-declaration that names another one is not followed.
    // port: src/core/symbol-linker.ts#usingTarget@d53e4d77dd79
    fn using_target(self, file: FileId, source: Text, declared_in: Text) -> Res<Option<NamespacedHit>> {
        let source = self.run.texts.get(source);
        let names = match source.strip_prefix("::") {
            Some(source) => vec![source.to_owned()],
            None => outward_names(Some(self.run.texts.get(declared_in)), source),
        };
        self.namespaced_function(file, &names, false, None)
    }

    /// The namespaces that the imports open which the file sees (`using namespace league::util;`), and the names that they bring one by
    /// one (`using ::league::rank;`).
    // port: src/core/symbol-linker.ts#namespaceImports@851dd2e5fd99
    pub(super) fn namespace_imports(self, file: FileId) -> Res<&'r NamespaceImports> {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.modules.namespace_imports.of_or_try(run, file, || {
            let mut imports = NamespaceImports::default();
            for import in self.visible_imports(file)? {
                let source = run.text(import.source);
                let mut names = run.specifiers(import).iter();
                let only = names.next().filter(|_| names.next().is_none());
                if (source.contains("::") || only.is_some_and(|only| import.source == only)) && js_regex!(r"^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$").test(source) {
                    imports.opened.push(import.source.into());
                }
                let Some(leaf) = only.filter(|leaf| !imports.declared.contains_key(leaf)) else { continue };
                if from_the_top(source).strip_suffix(run.texts.get(leaf)).is_some_and(|around| around.ends_with("::")) {
                    let declared_in = import.declared_in(model).map(Text::from).and_then(Text::said);
                    imports.declared.insert(leaf, (import.source.into(), declared_in));
                }
            }
            Ok(imports)
        })
    }

    /// The function that a call names through a namespace: `leaf` in the `path` that it writes, looked up from the caller's namespace
    /// outwards, or, without a path, by its bare name in the namespaces around the caller and those that a `using` opens.
    // port: src/core/symbol-linker.ts#functionThroughNamespace@5ab6d5d8ada3
    pub(crate) fn function_through_namespace(
        self,
        (file, symbol): (FileId, Text),
        call: NamespaceCall,
        leaf: Text,
        path: Option<&str>,
    ) -> Res<Option<NamespacedHit>> {
        let (run, texts, language) = (self.run, &self.run.texts, self.run.language_of(file));
        let around = self.caller_namespace(file, symbol)?;
        let around_text = around.map(|around| texts.get(around));
        let leaf_text = texts.get(leaf);
        let inside = |space: &str| [space, "::", leaf_text].concat();
        if let Some(path) = path {
            // The caller's scope never makes a name of the library (`std`) one of the project.
            if in_library_namespace(run, language, path) {
                return Ok(None);
            }
            let mut names = outward_names(around_text, &inside(path));
            match self.aliased_qualifier(file, call, texts.keep(path), around)? {
                Told::Nothing => return Ok(None),
                Told::Is((meant, depth)) => {
                    let meant = texts.get(meant);
                    if in_library_namespace(run, language, meant) {
                        return Ok(None);
                    }
                    // A namespace inside the one of the alias hides the alias. The names run from the caller's namespace out to the
                    // global one, whose depth is 0.
                    names.truncate((names.len() - 1).saturating_sub(depth as usize));
                    names.push(inside(meant));
                }
                Told::Unsaid => {
                    // `using league::club;` and then `club::rank(kit)`: the path of the declaration counts too, last.
                    let head = path.split("::").next().unwrap_or("");
                    let declared = match texts.find(head) {
                        Some(head) => self.namespace_imports(file)?.declared.get(&head),
                        None => None,
                    };
                    if let Some((source, None)) = declared {
                        names.push(inside(&[from_the_top(texts.get(*source)), &path[head.len()..]].concat()));
                    }
                }
            }
            return self.namespaced_function(file, &names, true, Some(call));
        }
        let imports = self.namespace_imports(file)?;
        // `using ::kit::wash;` says which function the bare name is: the namespaces around are not searched for it.
        if let Some((source, declared_in)) = imports.declared.get(&leaf) {
            return match declared_in {
                Some(declared_in) => self.using_target(file, *source, *declared_in),
                None => self.namespaced_function(file, &[from_the_top(texts.get(*source)).to_owned()], false, None),
            };
        }
        // Of the namespaces around it, the global one does not count here.
        let mut names = outward_names(around_text, leaf_text);
        names.pop();
        names.extend(imports.opened.iter().map(|space| inside(texts.get(*space))));
        self.namespaced_function(file, &names, true, None)
    }

    /// What a call links that was read without its path (`league::rank(kit)`, with `league` as the path) and so found the global function
    /// of `link`: the one that the project has in the namespace, nothing where it has several that no number of arguments tells apart, and
    /// `link` where it has none. The global one can be that of the namespace after all: a `using ::rank;`, an include inside of the
    /// namespace and a macro that opens it all read as global.
    // port: src/core/symbol-linker.ts#namespacesOwnFunction@2a6e394da828
    pub(crate) fn namespaces_own_function(self, link: Link, call: NamespaceCall, name: Text, path: &str) -> Res<Option<Link>> {
        let (file, texts) = (link.source_file, &self.run.texts);
        if let Some(NamespacedHit { hit, .. }) = self.function_through_namespace((file, link.source_symbol), call, name, Some(path))? {
            if hit.file == link.target_file && hit.def.line == link.target_line {
                return Ok(Some(link));
            }
            let moved = Link { target_file: hit.file, target_symbol: hit.def.name, target_line: hit.def.line, confidence: Some(Confidence::Inferred), ..link };
            return Ok(Some(moved.by(SymbolLinkStrategy::Direct)));
        }
        let around = self.caller_namespace(file, link.source_symbol)?.map(|around| texts.get(around));
        let names = outward_names(around, &[path, "::", texts.get(name)].concat());
        Ok((!self.namespaced_function_named(self.run.language_of(file), &names)).then_some(link))
    }
}
