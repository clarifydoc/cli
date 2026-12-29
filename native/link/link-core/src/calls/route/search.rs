//! The handler that no name in the file of the route leads to: the component of a page, or the function of the name in some file
//! of the project.

use super::RouteLinks;
use crate::basics::names::after_last;
use crate::classes::Hit;
use crate::shape::SETUP;
use crate::{Link, Point, Res, Site, TypeRef};
use link_api::Text;
use link_shared::dispatch::COMPONENT;
use link_shared::written::is_one_word;
use link_shared::{family_name, file_name};
use model::{Confidence, FileId, FileRef, ImportInfo, RouteInfoKind, SymbolLinkStrategy};

impl<'m> RouteLinks<'_, '_, 'm> {
    /// `unseen`: the name is one of the file's own functions, nested where the route does not see it.
    pub(super) fn searched_handler(&self, handler: Text, unseen: bool) -> Res<Vec<Link>> {
        let (cx, run, model, line) = (self.cx, self.cx.run, self.cx.run.model(), self.route.line);
        let written = run.texts.get(handler);
        let name = run.texts.keep(after_last(written, if written.contains('#') { "#" } else { "." }));
        if let Some(component) = self.component(name)? {
            return Ok(vec![self.link(handler, component, Confidence::Extracted, SymbolLinkStrategy::RouteComponent)]);
        }
        // Where files are routes, the file of the route is the page. The file of a router is none.
        if self.route.kind == RouteInfoKind::Frontend && self.is_component_file() {
            let own = self.symbol_of(self.file, SETUP).unwrap_or((self.file, run.texts.keep(COMPONENT), line).into());
            return Ok(vec![self.link(handler, own, Confidence::Extracted, SymbolLinkStrategy::RouteSelf)]);
        }
        // A route that was moved onto the definition of its handler (a `resources` row on `def index`) is served by that method.
        if let Some(on) = cx.method_at_route(self.file, name, line).filter(|on| on.function.of(model).line == line) {
            return Ok(vec![self.link(handler, (self.file, on.symbol(run), line), Confidence::Inferred, SymbolLinkStrategy::RouteScan)]);
        }
        self.scanned(handler, name, unseen)
    }

    /// Whether the file of the route is one component as a whole, as its language says by the ending.
    fn is_component_file(&self) -> bool {
        let run = self.cx.run;
        let endings = run.facts_for(run.language_of(self.file)).and_then(|stated| stated.component_extensions);
        endings.is_some_and(|endings| endings.of(run.model()).iter().any(|ending| run.path(self.file).ends_with(run.text(*ending))))
    }

    /// The root of the component that a page shows, or what a module of an API gives out under the name: through the path that
    /// the route states, and through the import that binds the name. The root is where the calls of the component begin.
    ///
    /// The import decides over a component that is stated by its name alone, since that name finds any file that is called so
    /// (`<Dashboard />` of a missing `./pages/Dashboard`). A relative import that leads nowhere ends the search. Behind one that
    /// is not relative, an alias that nothing resolves, the name is tried.
    fn component(&self, name: Text) -> Res<Option<Hit>> {
        let (cx, run) = (self.cx, self.cx.run);
        let is_path = |source: &str| source.starts_with(['.', '/']);
        let stated = self.route.component_path.flatten().map(|path| match path {
            FileRef::File(file) => run.path(file),
            FileRef::Path(path) => run.text(path),
        });
        let stated = stated.filter(|path| !path.is_empty());
        let by_name = stated.filter(|path| !is_path(path));
        let bound = by_name.map_or(name, |component| run.texts.keep(component));
        // Bound where the route is written: two functions may each require another router under one name.
        let imports = cx.imports_at_line(self.file, Some(self.route.line));
        let import = imports.iter().find(|import| !import.is_type && imports.lists(cx.run, import, bound));
        let source = import.map(|import| run.text(import.source));
        let by_name = by_name.filter(|_| !source.is_some_and(is_path));
        for spec in [stated.filter(|path| is_path(path)), source, by_name].into_iter().flatten() {
            let file = match cx.own_import_file(run.texts.keep(spec), self.file)? {
                Some(file) => Some(file),
                None => cx.paths.resolve_target(spec, self.file)?,
            };
            if let Some(file) = file {
                return self.component_in(file, name, import).map(Some);
            }
        }
        Ok(None)
    }

    /// What the file gives the route under the name.
    fn component_in(&self, file: FileId, name: Text, import: Option<&'m ImportInfo>) -> Res<Hit> {
        let (cx, run) = (self.cx, self.cx.run);
        let of_api = self.route.kind == RouteInfoKind::Api;
        // The default export of an API module is the function it exports, whatever either file calls it.
        let whole = || run.texts.get(name) == self.route.handler.map_or("", |handler| run.text(handler));
        if of_api && import.is_some_and(|import| whole() && cx.default_binding(import, name)) {
            if let Some(served) = cx.default_definition(file)?.filter(|served| cx.function_at(served.file, served.def).is_some()) {
                return Ok(served.into());
            }
        }
        // `import { showCar as displayCar }`: the file declares the name it exports.
        let exported = import.and_then(|import| cx.own_value(import.aliases(run.model()), name));
        let symbols = &cx.tables.symbols;
        let named = exported.and_then(Text::said).and_then(|exported| symbols.get(file, exported)).or_else(|| symbols.get(file, name));
        let (def, renamed) = if of_api {
            // A name that the module exports for another symbol is never its private namesake.
            let given = cx.exported_symbol(file, exported.unwrap_or(name), named)?;
            (given.def, given.renamed)
        } else {
            (named, false)
        };
        let root = || self.symbol_of(file, SETUP).or_else(|| self.symbol_of(file, stem(run.path(file))));
        let found = def.map(|def| Hit::of(file, def)).or_else(|| root().filter(|_| !renamed));
        // A component that has only a template, or a script of imports, declares nothing: the route leads to its page all the same.
        Ok(found.unwrap_or((file, run.texts.keep(COMPONENT), 1).into()))
    }

    fn symbol_of(&self, file: FileId, name: &str) -> Option<Hit> {
        let name = self.cx.run.texts.find(name)?;
        self.cx.tables.symbols.get(file, name).map(|def| Hit::of(file, def))
    }

    /// The function of the name in any file of the languages that go with the route's, without an import to prove it. Where the
    /// handler names its class, only a file that has the class, or is called like it.
    ///
    /// The first one is linked, as a guess. It is none where the class is named and one file alone defines that method of it: the
    /// route states its target then, and only the import is missing.
    fn scanned(&self, handler: Text, name: Text, unseen: bool) -> Res<Vec<Link>> {
        let (cx, run) = (self.cx, self.cx.run);
        let written = run.texts.get(handler);
        let mut parts = written.split(['#', '.']).filter(|part| !part.is_empty()).rev();
        let class = parts.next().and(parts.next()).map(|class| run.texts.keep(class));
        let method = class.map(|class| run.texts.member(class, name));
        // A route that names its class in full (`League\Http\Squad\ShowController`) is served by the class of that namespace.
        let owner = self.route.owner.map(|owner| run.text(owner)).filter(|owner| owner.contains(['\\', '.', ':']));
        let owner_namespace = class.and_then(|class| namespace_before(owner?, run.texts.get(class)));

        let family = family_name(run, self.file);
        let (mut found, mut exact, mut declared) = (Vec::new(), 0, Vec::new());
        for &file in cx.files_defining(name) {
            let Some(def) = cx.tables.symbols.get(file, name) else { continue };
            // A private function of another file is out of reach where that file exports something else under its name.
            if file != self.file && cx.exported_symbol(file, name, Some(def))?.renamed {
                continue;
            }
            if unseen && file == self.file && cx.function_at(file, *def).is_some() {
                continue;
            }
            if family.zip(family_name(run, file)).is_some_and(|(own, other)| own != other) {
                continue;
            }
            let is_method = method == Some(def.name);
            if let Some((class, method)) = class.zip(method) {
                let has = |name: Text| cx.tables.symbols.get(file, name).is_some();
                if !has(class) && !has(method) && stem(run.path(file)) != run.texts.get(class) {
                    continue;
                }
                if !is_method && !self.may_be_of(TypeRef { name: class, file }, def.name, def.line) {
                    continue;
                }
                exact += u32::from(is_method);
            }
            let hit = Hit::of(file, def);
            found.push(hit);
            if let (Some(expected), Some(namespace), true) = (&owner_namespace, run.analysis(file).declared_namespace, is_method) {
                if joined(namespace_parts(run.text(namespace))) == *expected {
                    declared.push(hit);
                }
            }
        }
        if let [declared] = declared[..] {
            return Ok(vec![self.link(handler, declared, Confidence::Inferred, SymbolLinkStrategy::RouteScan)]);
        }
        let Some(first) = found.first().copied() else { return Ok(Vec::new()) };
        let stated = class.filter(|_| found.len() == 1 && exact == 1);
        let confidence = if stated.is_some() { Confidence::Inferred } else { Confidence::Ambiguous };
        let mut links = vec![self.link(handler, first, confidence, SymbolLinkStrategy::RouteScan)];
        if let Some(class) = stated.filter(|class| cx.interface_at(first.file, *class).is_some()) {
            links.extend(self.implementation(handler, name, TypeRef { name: class, file: first.file })?);
        }
        Ok(links)
    }

    /// Whether a definition of the handler's name that is not the class's own by its name can be meant: a member of a class
    /// with a namespace before its name, or a function that no class of the name leaves outside.
    pub(super) fn may_be_of(&self, class: TypeRef, symbol: Text, line: u32) -> bool {
        let (texts, name) = (&self.cx.run.texts, self.cx.run.texts.get(class.name));
        match texts.get(symbol).rsplit_once('.') {
            Some((owner, _)) => owner.strip_suffix(name).is_some_and(|before| before.is_empty() || before.ends_with(['.', '\\']) || before.ends_with("::")),
            None => self.cx.class_info(class).is_none_or(|class| class.line <= line && line <= class.end_line),
        }
    }

    /// A handler that the route states on an interface runs in the implementation that a container binds to it, or in the only
    /// one. Never one of two.
    fn implementation(&self, handler: Text, name: Text, interface: TypeRef) -> Res<Option<Link>> {
        let site = Site { of_route: true, ..self.site(self.file, handler) };
        let point = Point { container: Some(true), ..Point::of_type(interface.name, Some(interface.file), name, Text::EMPTY) };
        let through = self.cx.link_through_point(site, point, name, None)?;
        let is_implementation = |link: &Link| matches!(link.strategy, SymbolLinkStrategy::DiBinding | SymbolLinkStrategy::InterfaceRedirect);
        Ok(through.filter(|link| is_implementation(link) && link.target_file != interface.file))
    }
}

/// The name of the file without its folders and its last ending.
pub(super) fn stem(path: &str) -> &str {
    let name = file_name(path);
    name.rsplit_once('.').filter(|(_, ending)| is_one_word(ending)).map_or(name, |(stem, _)| stem)
}

fn namespace_parts(written: &str) -> Vec<&str> {
    written.split(['\\', '.']).flat_map(|part| part.split("::")).filter(|part| !part.is_empty()).collect()
}

fn joined(parts: Vec<&str>) -> String {
    parts.join("\\").to_lowercase()
}

/// The namespace that stands before the class in its full name. `None` where the name is of another class.
pub(super) fn namespace_before(owner: &str, class: &str) -> Option<String> {
    let mut parts = namespace_parts(owner);
    (parts.pop() == Some(class)).then(|| joined(parts))
}
