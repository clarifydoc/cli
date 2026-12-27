//! The names of the functions that a file declares, and what a definition of a file is by its name.

use super::memo::FunctionNames;
use crate::name_set::NameSet;
use crate::{Cx, Link, Res};
use link_api::Text;
use model::{FileId, SymbolLinkStrategy};

impl Link {
    /// Whether the rule that made the link only took a definition for want of another one.
    pub(crate) fn is_guess(&self) -> bool {
        matches!(self.strategy, SymbolLinkStrategy::UniqueGlobal | SymbolLinkStrategy::UniqueGlobalBlind | SymbolLinkStrategy::TypeArgument)
    }
}

/// Everything that stands before a point of the name: `kit` and `kit.home` of `kit.home.wash`.
pub(super) fn before_points(name: &str) -> impl Iterator<Item = (&str, &str)> {
    name.match_indices('.').map(|(dot, _)| (&name[..dot], &name[dot + 1..]))
}

impl<'r> Cx<'r, '_> {
    /// The names of the functions of the file.
    // port: src/core/symbol-linker.ts#functionNameIndex@22f8bab9cc92
    pub(crate) fn function_name_index(self, file: FileId) -> Res<&'r FunctionNames> {
        let (run, texts) = (self.run, &self.run.texts);
        Ok(self.caches.rules.modules.function_names.of(file, || {
            let functions = run.analysis(file).functions.of(run.model());
            let names = || functions.iter().map(|function| Text::from(function.name));
            let prefixes = names().flat_map(|name| before_points(texts.get(name)).map(|(before, _)| texts.keep(before)));
            FunctionNames { count: functions.len() as u32, names: names().collect(), prefixes: prefixes.collect() }
        }))
    }

    /// The names of the functions and methods of the run that are the read accessor of a property, without their class.
    pub(super) fn getter_names(self) -> &'r NameSet {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        self.caches.rules.modules.getter_names.get_or_init(|| {
            let mut names: Vec<Text> = Vec::new();
            for file in run.files() {
                let functions = file.functions.of(model).iter().filter(|function| function.getter(model).is_some());
                names.extend(functions.map(|function| texts.keep(leaf(run.text(function.name)))));
                let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model));
                names.extend(methods.filter(|method| method.getter(model).is_some()).map(|method| Text::from(method.name)));
            }
            names.into_iter().collect()
        })
    }

    /// Whether the symbol names a function, a method or a class that the file declares, or its default export: a component file
    /// has nothing else.
    // port: src/core/symbol-linker.ts#isCallableSymbol@13d29594e2bc
    pub(super) fn is_callable_symbol(self, file: FileId, symbol: Text) -> bool {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let written = texts.get(symbol);
        if written == "default" {
            return run.analysis(file).exports.of(model).iter().any(|export| run.text(export.name) == "default");
        }
        if self.functions_named(file, symbol).next().is_some() {
            return true;
        }
        let classes = self.class_parts_named(file);
        let has_method = |(class, method): (&str, &str)| {
            let class = texts.find(class).map(|class| classes.of(class));
            class.into_iter().flatten().any(|class| class.of(model).methods.of(model).iter().any(|of| run.text(of.name) == method))
        };
        classes.of(symbol).next().is_some() || before_points(written).any(has_method)
    }

    /// Whether the link leads to a class or to the constructor that is called like it, and not to a function or a method of that
    /// name.
    // port: src/core/symbol-linker.ts#landsOnClass@9f1696d7df5e
    pub(super) fn lands_on_class(self, link: &Link) -> bool {
        let mut parts = self.run.texts.get(link.target_symbol).split('.');
        let class = parts.next().unwrap_or("");
        if let Some(member) = parts.next() {
            return member == class && parts.next().is_none();
        }
        let lines = self.class_parts_named(link.target_file).of(link.target_symbol);
        lines.into_iter().any(|class| class.of(self.run.model()).line == link.target_line)
    }
}

/// What stands behind the last point.
pub(super) fn leaf(name: &str) -> &str {
    name.rfind('.').map_or(name, |dot| &name[dot + 1..])
}
