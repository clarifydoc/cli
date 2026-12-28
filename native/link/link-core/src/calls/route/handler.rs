//! The function that serves a route, by the name that the route gives it.

use super::{by_name_alone, RouteLinks};
use crate::basics::names::{after_last, before_last};
use crate::classes::Hit;
use crate::{Link, Res, Site, Told};
use js_regex::js_regex;
use link_api::Text;
use link_shared::only;
use model::{Confidence, FunctionInfo, Num, SymbolLinkStrategy};

impl<'m> RouteLinks<'_, '_, 'm> {
    /// The link to the handler. There can be two: to a method that an interface declares, and to the one that runs for it.
    pub(in crate::calls) fn handler_links(&self, handler: Text) -> Res<Vec<Link>> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        let mut link = self.resolved_handler(handler)?;
        // A name that the file only passes on (`export { listClubs as GET }`) is what its export leads to. One that leads
        // nowhere in the project stays the export of the file.
        let of_file = link.filter(|link| link.target_file == self.file);
        if let Some(export) = of_file.filter(|_| cx.tables.symbols.get(self.file, handler).is_some_and(|def| def.reexport())) {
            link = Some(self.passed_on(export, handler)?);
        }
        let elsewhere = link.is_some_and(|link| by_name_alone(&link) && names_another_class(texts.get(handler), texts.get(link.target_symbol)));
        let (link, unseen) = self.in_file(link, handler);
        // A handler that is named by its class is a method of that class or nothing. The method of another class that bears the
        // name is another action, and the route keeps the name of its handler without a link.
        if elsewhere {
            return Ok(Vec::new());
        }
        match link {
            Some(link) => Ok(vec![link]),
            None => self.searched_handler(handler, unseen),
        }
    }

    fn resolved_handler(&self, handler: Text) -> Res<Option<Link>> {
        if let Some(link) = (self.resolve)(self.site(self.file, handler))? {
            return Ok(Some(link));
        }
        match self.dotted_owner_handler(handler) {
            Some(link) => Ok(Some(link)),
            None => self.registrar_handler(handler),
        }
    }

    /// The link, led on to the definition that the file passes on under the name.
    fn passed_on(&self, link: Link, handler: Text) -> Res<Link> {
        let Some(passed) = self.cx.forwarded_definition(self.file, handler)?.filter(|passed| !passed.namespace) else { return Ok(link) };
        // A function that is nested in another one shares its name with a value that the module exports (`const show = build()`):
        // that is no proof that it is the one.
        let nested = if passed.file == self.file { self.cx.handler_in_file(self.file, passed.def.name, self.route.line) } else { Told::Unsaid };
        let is_it = match nested {
            Told::Is(nested) => nested.confidence == Confidence::Extracted,
            Told::Nothing => false,
            Told::Unsaid => true,
        };
        if !is_it {
            return Ok(link);
        }
        Ok(Link { target_file: passed.file, target_symbol: passed.def.name, target_line: passed.def.line, target_column: None, ..link })
    }

    /// The link, set on the method or the function of the file that the line of the route reaches under the name. A link into
    /// another file stays as it is. Beside it, whether the name is one of the file's functions that the route does not see.
    fn in_file(&self, link: Option<Link>, handler: Text) -> (Option<Link>, bool) {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        if link.is_some_and(|link| link.target_file != self.file) {
            return (link, false);
        }
        // A route that is declared on a method is served by that one: three controllers of one file can each define `list`.
        let is_bare = !run.texts.get(handler).contains(['.', '#']);
        if let Some(on) = is_bare.then(|| cx.method_at_route(self.file, handler, self.route.line)).flatten() {
            let method = on.function.of(model);
            let symbol = run.texts.member(run.class_name(on.class.of(model)), method.name);
            let link = self.set_on(link, handler, (symbol, method), None);
            if on.declared && on.overloaded {
                return (Some(Link { confidence: Some(Confidence::Extracted), declared: true, chosen: true, ..link }), false);
            }
            return (Some(link), false);
        }
        match cx.handler_in_file(self.file, handler, self.route.line) {
            Told::Is(found) => {
                let function = found.function.of(model);
                (Some(self.set_on(link, handler, (function.name.into(), function), Some(found.confidence))), false)
            }
            Told::Nothing => (link.filter(|link| !self.names_function(self.file, link)), true),
            Told::Unsaid => (link, false),
        }
    }

    /// The link with this function of the file as its target. Where there is none yet, several classes or functions of the file
    /// declare the name, so that the bare name is none of them.
    fn set_on(&self, link: Option<Link>, handler: Text, (symbol, function): (Text, &FunctionInfo), confidence: Option<Confidence>) -> Link {
        let target = Hit { file: self.file, symbol, line: function.line };
        let link = link.unwrap_or_else(|| self.link(handler, target, Confidence::Extracted, SymbolLinkStrategy::Direct));
        let target_column: Option<Num> = function.column(self.cx.run.model());
        Link { target_symbol: symbol, target_line: function.line, target_column, confidence: confidence.or(link.confidence), ..link }
    }

    /// Whether a link into the file leads to one of its functions, and not to a class or a member.
    // port: src/core/symbol-linker.ts#namesFunction@399c1a18d2b5
    pub(super) fn names_function(&self, file: model::FileId, link: &Link) -> bool {
        let model = self.cx.run.model();
        self.cx.functions_named(file, link.target_symbol).any(|function| function.of(model).line == link.target_line)
    }

    /// The handler `Owner.Sub.action` whose owner is a module with points in its name: the method `action` of the one class
    /// whose name ends in `Owner.Sub`, in the sub-project of the route before the others.
    // port: src/core/symbol-linker.ts#resolveDottedOwnerHandler@03fa4049df1a
    pub(super) fn dotted_owner_handler(&self, handler: Text) -> Option<Link> {
        let (cx, run) = (self.cx, self.cx.run);
        let read = js_regex!(r"^([A-Z]\w*(?:\.[A-Z]\w*)*)\.([a-z_]\w*[?!]?)$", "").exec(run.texts.get(handler), 0)?;
        let method = run.texts.keep(read.get(2)?);
        let candidates = cx.tables.dotted_class_suffix_index.get(run.texts.find(read.get(1)?)?)?;
        let hit = |class: &crate::NamedIn| Some(Hit::of(class.file, cx.tables.symbols.get(class.file, run.texts.member(class.name, method))?));
        let hits: Vec<Hit> = candidates.iter().filter_map(hit).collect();
        let project = |file| run.analysis(file).project_id;
        let same_project = hits.iter().filter(|hit| project(hit.file) == project(self.file));
        let chosen = only(same_project).or_else(|| only(&hits))?;
        Some(self.link(handler, *chosen, Confidence::Inferred, SymbolLinkStrategy::ClassName))
    }

    /// The handler that is named through the function around the route: its receiver, a parameter or a field of either
    /// (`s.clubs.List` in `func (s *Server) Routes(e *echo.Echo)`). It is what a call written in that function would mean, where
    /// those names have their types. The link stays the route's.
    // port: src/core/symbol-linker.ts#resolveRegistrarHandler@faae91b85a8f
    fn registrar_handler(&self, handler: Text) -> Res<Option<Link>> {
        let (run, model, line) = (self.cx.run, self.cx.run.model(), self.route.line);
        if !js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$", "").test(run.texts.get(handler)) {
            return Ok(None);
        }
        let analysis = run.analysis(self.file);
        let functions = analysis.functions.of(model).iter().map(|function| (None, function));
        let methods = analysis.classes.of(model).iter().flat_map(|class| class.methods.of(model).iter().map(move |method| (Some(class), method)));
        let around = functions.chain(methods).filter(|(_, function)| function.line <= line && line <= function.end_line);
        // The first of the smallest.
        let Some((class, function)) = around.min_by_key(|(_, function)| function.end_line - function.line) else { return Ok(None) };
        let registrar = class.map_or(function.name.into(), |class| run.texts.member(run.class_name(class), function.name));
        let link = (self.resolve)(Site { symbol: registrar, ..self.site(self.file, handler) })?;
        // A last name that is guessed across the project says nothing that the names of the function did not.
        Ok(link.filter(|link| !by_name_alone(link)).map(|link| Link { source_symbol: self.symbol, ..link }))
    }
}

/// Whether the handler is named by its class (`BookController.create`) and the symbol is a member of another one. A name in
/// small letters before the point is a variable (`h.ListUsers`). The class may have a namespace before it.
pub(super) fn names_another_class(handler: &str, target: &str) -> bool {
    let Some(owner) = js_regex!(r"^([A-Z]\w*)\.\w+$", "").exec(handler, 0).and_then(|read| read.get(1).map(str::to_owned)) else { return false };
    after_last(before_last(target, "."), ".") != owner
}
