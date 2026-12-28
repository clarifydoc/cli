//! Who names a symbol without calling it.

use super::Tail;
use crate::classes::Hit;
use crate::imports::Defined;
use crate::tables::SymbolDef;
use crate::{Cx, Link, Res, Told};
use link_api::Text;
use model::{ExportInfoKind, FileId, ImportInfo, SymbolLinkStrategy};

/// Adds a link from every import to what each of its names means: the definition, as a call through the import reaches it,
/// also where the imported module only hands the name on.
// port: src/core/symbol-linker.ts#buildReverseReferenceLinks@c4189b1f6d0e
pub(super) fn reverse_reference_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    for analysis in cx.run.files() {
        for import in cx.run.imports_of(analysis.file_path).iter().filter(|import| !import.is_type) {
            for link in cx.references_of(analysis.file_path, import)? {
                tail.links.add(link);
            }
        }
    }
    Ok(())
}

impl<'r> Cx<'r, '_> {
    /// The links of one import.
    fn references_of(self, file: FileId, import: &ImportInfo) -> Res<Vec<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let link = |name: Text, target: FileId, def: SymbolDef| {
            let target = Hit { file: target, symbol: def.name, line: def.line };
            Link::between((file, texts.keep("(reference)"), import.line), name, target).by(SymbolLinkStrategy::Reference)
        };
        let specifiers = run.specifiers(import);
        // An import of one member ends in the member (`import a.b.Helpers.shout`): the module it names is the file.
        let member_of = import.in_scope.map(|in_scope| in_scope.of(model)).filter(|in_scope| in_scope.names.is_some());
        let found = self.paths.resolve_target(run.text(import.source), file)?;
        let (source, found) = match member_of.filter(|_| found.is_none()) {
            Some(in_scope) => (in_scope.module, self.paths.resolve_target(run.text(in_scope.module), file)?),
            None => (import.source, found),
        };
        // The function that the namespace declares, and never one of the name in another file.
        if let Some(name) = specifiers.first().filter(|_| specifiers.len() == 1 && import.constant(model).is_none()) {
            match self.imported_namespaced_function(file, source.into(), found)? {
                Told::Unsaid => {}
                Told::Nothing => return Ok(Vec::new()),
                Told::Is(of) => return Ok(if of.file == file { Vec::new() } else { vec![link(name, of.file, of.def)] }),
            }
        }
        let Some(target) = found.filter(|target| *target != file) else { return Ok(Vec::new()) };
        if !self.within_import_confinement(source.into(), file, target, None)? {
            return Ok(Vec::new());
        }
        // A class of the project that was found by the name of its file is not the one of another package.
        let language = run.language_of(file);
        let declares = run.states(language, |facts| facts.imports_declared_packages) || run.states(language, |facts| facts.single_type_imports_shadow_package);
        let around = if run.states(language, |facts| facts.imports_relative_to_package) { self.package_of(file) } else { "" };
        if declares && self.imports_other_package(run.text(source), target, around) {
            return Ok(Vec::new());
        }
        // An include names the stem of its header, which reads as the declaration of that name in the header.
        let mut links = Vec::new();
        for name in specifiers.iter().chain(import.include_stem.map(Text::from)) {
            if let Some(Defined { file: of, def, .. }) = self.reference_of(file, import, run.text(source), target, name)? {
                links.push(link(name, of, def));
            }
        }
        Ok(links)
    }

    /// What one name of an import means.
    fn reference_of(self, file: FileId, import: &ImportInfo, source: &str, target: FileId, spelled: Text) -> Res<Option<Defined>> {
        let (run, model) = (self.run, self.run.model());
        // The default export, by whatever name the module gives it.
        let is_default = self.default_binding(import, spelled);
        let own = if is_default {
            let default = run.analysis(target).exports.of(model).iter().find(|export| export.kind == ExportInfoKind::Default);
            default.and_then(|export| export.source_name).map(Text::from)
        } else {
            None
        };
        // A function that the module exports without a name is that one, and never one of the name that it keeps to itself.
        let default = run.texts.keep("default");
        let is_anonymous = || is_default && self.symbol_in(target, default).is_some_and(|def| self.function_at(target, *def).is_some());
        let name = match own {
            Some(own) => own,
            None if is_anonymous() => default,
            None => self.own_value(import.aliases(model), spelled).unwrap_or(spelled),
        };
        let mut def: Option<&'r SymbolDef> = self.symbol_in(target, name);
        if own.is_none() {
            def = self.exported_symbol(target, name, def)?.def;
        }
        let forwarded = match def {
            Some(def) if !def.reexport() => None,
            None if is_default => self.default_definition(target)?,
            _ => self.forwarded_definition(target, name)?,
        };
        // Not back into the file that imports: a module that takes its own name through a barrel depends on the barrel.
        let forwarded = forwarded.filter(|forwarded| !forwarded.namespace && forwarded.file != file);
        let Some(meant) = forwarded.or(def.map(|def| Defined::of(target, *def))) else { return Ok(None) };
        // The class with as many type parameters as the import writes (`using Outcome = League.Outcome;` beside `Outcome<T>`).
        let twin = self.arity_twin(file, Some(import.line), Some(source), meant.file, meant.def.name);
        let twin = twin.and_then(|twin| Some(Defined::of(twin.file, *self.symbol_in(twin.file, twin.name)?)));
        Ok(Some(twin.unwrap_or(meant)))
    }
}
