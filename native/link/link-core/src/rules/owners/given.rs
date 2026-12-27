//! What a file has without declaring or importing it: the procedures of its project, the macros of what it includes, and what
//! a framework puts into its parameters.

use super::memo::{GlobalKey, Macros};
use crate::classes::{Hit, MemberSide};
use crate::languages::imports_share_scope;
use crate::tables::InFile;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use link_shared::only;
use model::{says, FileId, Id, Language, List, MacroInfo, ProjectGlobal, Str};

/// How many files deep the macros of an include are looked for, the file itself among them.
const MOST_LEVELS: usize = 4;

impl<'r, 'm> Cx<'r, 'm> {
    /// The function that the framework hands to a parameter of the name in the file: one of the file itself, else that of the
    /// file nearest to it.
    // port: src/core/symbol-linker.ts#injectedFunction@83405468d4b3
    pub(crate) fn injected_function(self, file: FileId, name: Text) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let Some(injects) = run.ask(run.language_of(file)).parameter_injector()? else { return Ok(None) };
        let mut nearest: Option<Hit> = None;
        let length = |file: FileId| run.path(file).encode_utf16().count();
        for &declaring in self.files_defining(name) {
            let Some(function) = self.functions_named(declaring, name).next() else { continue };
            let function = function.of(model);
            let decorators: Vec<&str> = function.decorators.of(model).iter().map(|one| run.text(*one)).collect();
            if !injects(&decorators, run.path(declaring), run.path(file)) {
                continue;
            }
            let hit = Hit { file: declaring, symbol: name, line: function.line };
            if declaring == file {
                return Ok(Some(hit));
            }
            if nearest.is_none_or(|nearest| length(declaring) > length(nearest.file)) {
                nearest = Some(hit);
            }
        }
        Ok(nearest)
    }

    /// The macro that a bare call names: the file's own, else the one of the files that it includes, on the nearest level that
    /// has any. Two on one level, for two platforms, decide nothing.
    // port: src/core/symbol-linker.ts#macroDefinition@a307ee3dbf62
    pub(crate) fn macro_definition(self, file: FileId, name: Text) -> Res<Option<InFile<MacroInfo>>> {
        let (run, caches) = (self.run, &self.caches.rules.owners);
        let named = caches.macro_names.get_or_init(|| run.files().iter().flat_map(|one| self.macros_of(one.file_path)).map(|(_, name)| name).collect());
        if !named.contains(name) {
            return Ok(None);
        }
        let own = self.macros_of(file).find(|(_, own)| *own == name);
        if let Some((own, _)) = own {
            return Ok(Some((file, own)));
        }
        if !imports_share_scope(run, run.language_of(file)) {
            return Ok(None);
        }
        let levels = caches.macro_reach.of_or_try(file, || self.included_macros(file))?;
        let nearest = levels.iter().find_map(|level| level.get(&name));
        Ok(nearest.and_then(|all| only(all.iter().copied())))
    }

    fn macros_of(self, file: FileId) -> impl Iterator<Item = (Id<MacroInfo>, Text)> + 'm {
        let model = self.run.model();
        let macros = self.run.analysis(file).macros(model).unwrap_or_default();
        macros.ids().map(|one| (one, one.of(model).name.into()))
    }

    /// The macros of the files that the file includes, then those that these include. One that its file takes back is its own
    /// alone.
    fn included_macros(self, file: FileId) -> Res<Vec<Macros>> {
        let (run, model) = (self.run, self.run.model());
        let project = run.analysis(file).project_id;
        let mut seen: NumberMap<FileId, ()> = NumberMap::default();
        seen.insert(file, ());
        let (mut levels, mut level) = (Vec::new(), vec![file]);
        while levels.len() < MOST_LEVELS && !level.is_empty() {
            let (mut named, mut next) = (Macros::default(), Vec::new());
            for from in level {
                for import in run.imports_of(from).iter().filter(|import| import.executes(model).is_none()) {
                    let Some(included) = self.import_path(import.source.into(), from)? else { continue };
                    if seen.insert(included, ()).is_some() || run.analysis(included).project_id != project {
                        continue;
                    }
                    for (one, name) in self.macros_of(included).filter(|(one, _)| one.of(model).file_scoped.is_none()) {
                        named.entry(name).or_default().push((included, one));
                    }
                    next.push(included);
                }
            }
            levels.push(named);
            level = next;
        }
        Ok(levels)
    }

    /// The name as the language compares what is called.
    fn callable_key(self, language: Language, name: Text) -> Text {
        if self.callables_fold_case(language) {
            self.run.texts.keep(&self.run.texts.get(name).to_lowercase())
        } else {
            name
        }
    }

    /// The one procedure of the sub-project and the language that is in scope everywhere under the name, called bare (`head` is
    /// empty) or through its module (`Helpers.LogIt`). What the scopes of the caller hold under that name comes before it, and
    /// so does what may be a member of a base that nobody has stated. A module of a namespace counts for who opens it. The
    /// members of a type come behind the modules, where the file or the build imports the type by its path.
    // port: src/core/symbol-linker.ts#projectGlobalMember@1753b0708003
    pub(crate) fn project_global_member(self, file: FileId, symbol: Text, head: Option<Text>, name: Text, line: u32) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let Some(head) = head else { return Ok(None) };
        let analysis = run.analysis(file);
        let language = analysis.language;
        let key = |name: Text| self.callable_key(language, name);
        let index = self.caches.rules.owners.project_globals.get_or_init(|| self.index_project_globals());
        let Some(named) = index.get(&GlobalKey { project: analysis.project_id.into(), language, name: key(name) }) else { return Ok(None) };
        let bare = head == Text::EMPTY;
        let Some((declaring, global)) = self.project_global_in_sight(file, named, head) else { return Ok(None) };

        // A parameter, a local or a field of the name is nearer.
        let asked = key(if bare { name } else { head });
        let is_asked = |name: Str| key(name.into()) == asked;
        if let Some((caller, locals)) = self.enclosing_callable_at(file, symbol, line)? {
            if caller.of(model).params.of(model).iter().any(|param| is_asked(param.name)) || locals.iter().any(|local| is_asked(local.name)) {
                return Ok(None);
            }
        }
        let names_it = |names: Option<List<Str>>| names.unwrap_or_default().of(model).iter().any(|name| is_asked(*name));
        if bare && names_it(analysis.implicit_members(model)) {
            return Ok(None);
        }
        if let Some(owner) = self.caller_class_at(file, symbol, line)?.and_then(Text::said) {
            let class = analysis.classes.of(model).iter().find(|class| run.class_name(class) == owner);
            if let Some((class, base)) = class.filter(|_| bare).and_then(|class| Some((class, class.extends.filter(|base| says(Some(*base)))?))) {
                let base = self.receiver_type_name(Some(run.text(base)), language, false).unwrap_or(base.into());
                let base_file = self.type_file_for(base, file, analysis.project_id.into(), base)?;
                let members = class.base_members(model);
                if base_file.is_none() && (members.is_none() || names_it(members)) {
                    return Ok(None);
                }
            }
            let holds = class.is_some_and(|class| {
                class.methods.of(model).iter().any(|own| is_asked(own.name)) || class.properties.of(model).iter().any(|own| is_asked(own.name))
            });
            if holds || (bare && self.find_method_in_class(owner, file, name, None, MemberSide::Instance, false)?.is_some()) {
                return Ok(None);
            }
        }
        let def = self.symbol_in(declaring, global.of(model).symbol.into())?;
        Ok(def.map(|def| Hit { file: declaring, symbol: def.name, line: def.line }))
    }

    /// Of the procedures of a name the one that the file sees, where it sees one.
    fn project_global_in_sight(self, file: FileId, named: &[InFile<ProjectGlobal>], head: Text) -> Option<InFile<ProjectGlobal>> {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(file);
        let key = |name: Text| self.callable_key(analysis.language, name);
        let text = |name: Str| run.texts.get(key(name.into()));
        let wide = || self.project_imports_of(file).iter().copied();
        let opened: Vec<&str> = analysis
            .open_namespaces(model)
            .unwrap_or_default()
            .of(model)
            .iter()
            .map(|name| (*name).into())
            .chain(wide())
            .map(|name| run.texts.get(key(name)))
            .collect();
        // A root namespace may stand before the one that is written.
        let opens = |path: &str| opened.iter().any(|open| open.strip_suffix(path).is_some_and(|before| before.is_empty() || before.ends_with('.')));
        let in_sight = |global: &ProjectGlobal| {
            let Some(namespace) = global.namespace.filter(|namespace| says(Some(*namespace))).map(text) else { return true };
            // The import may open the module itself.
            opens(namespace) || global.module.is_some_and(|module| opens(&[namespace, ".", text(module)].concat()))
        };
        let is_head = |global: &ProjectGlobal| head == Text::EMPTY || global.module.is_some_and(|module| key(module.into()) == key(head));
        let of_type = |(_, global): &&InFile<ProjectGlobal>| global.of(model).of_type.is_some();
        let mut modules = named.iter().filter(|one| !of_type(one) && in_sight(one.1.of(model)) && is_head(one.1.of(model))).peekable();
        if modules.peek().is_some() || head != Text::EMPTY {
            return only(modules.copied());
        }
        let mut types = named.iter().filter(of_type).peekable();
        types.peek()?;
        let whole = run.imports_of(file).iter().filter(|import| run.specifiers(import).is_empty()).map(|import| import.source.into());
        let imported: Vec<&str> = whole.chain(wide()).map(|name| run.texts.get(key(name))).collect();
        let roots = self.tables.root_namespaces.get(analysis.project_id.into()).map_or(&[][..], |roots| &roots[..]);
        let is_imported = |global: &ProjectGlobal| {
            let namespace = global.namespace.filter(|namespace| says(Some(*namespace)));
            let module = global.module.map_or("", |module| run.text(module));
            let path = namespace.map_or_else(|| module.to_string(), |namespace| [run.text(namespace), ".", module].concat());
            let path = run.texts.get(key(run.texts.keep(&path)));
            let behind = |import: &str, root: &str| import.strip_prefix(root).and_then(|rest| rest.strip_prefix('.')) == Some(path);
            imported.iter().any(|import| *import == path || roots.iter().any(|root| behind(import, run.texts.get(key(*root)))))
        };
        only(types.copied().filter(|(_, global)| is_imported(global.of(model))))
    }

    /// Every procedure that a file puts into the scope of its project, by its name. One that it states twice stands there once.
    fn index_project_globals(self) -> NumberMap<GlobalKey, Vec<InFile<ProjectGlobal>>> {
        let (run, model) = (self.run, self.run.model());
        let mut index: NumberMap<GlobalKey, Vec<InFile<ProjectGlobal>>> = NumberMap::default();
        for file in run.files() {
            for global in file.project_globals(model).unwrap_or_default().ids() {
                let name = self.callable_key(file.language, global.of(model).name.into());
                let named = index.entry(GlobalKey { project: file.project_id.into(), language: file.language, name }).or_default();
                if !named.iter().any(|(at, one)| *at == file.file_path && one.of(model).symbol == global.of(model).symbol) {
                    named.push((file.file_path, global));
                }
            }
        }
        index
    }
}
