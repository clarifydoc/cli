//! The function that a call reaches, asked to type what the call gives. Typing a value may ask for the very call that gives
//! it, so each call is open only once.

use super::consumer_of;
use super::results::no_receiver;
use super::written::closing_paren;
use crate::basics::links::receiver_namespace;
use crate::calls::{guards, PackageCall};
use crate::classes::MemberSide;
use crate::imports::Defined;
use crate::languages::imports_share_scope;
use crate::{Cx, Link, Place, Point, Res, Segment, Site, SymbolDef, TypeRef};
use link_api::Text;
use model::{CallFactsHas, CallInfo, CallInfoKind, FileId, FunctionInfo, Id, SymbolLinkRelation};

/// As a function: a construction, and a function that is only named, give another value.
fn is_call(link: &Link) -> bool {
    link.relation == SymbolLinkRelation::Calls
}

impl<'m> Cx<'_, 'm> {
    /// The first call of the name that the caller writes.
    pub(super) fn call_in(self, file: FileId, symbol: Text, name: Text) -> Res<Option<&'m CallInfo>> {
        let model = self.run.model();
        let caller = self.enclosing_callable(file, symbol)?;
        Ok(caller.and_then(|caller| caller.of(model).calls.of(model).iter().find(|call| call.name == name)))
    }

    /// What the call links to. `None` where it is asked inside its own answer.
    fn guarded_link(self, site: Site<'m>) -> Res<Option<Link>> {
        let call = PackageCall { file: site.file, symbol: site.symbol, name: site.name, in_chain: false };
        let Some(_open) = guards::open(&self.caches.calls.resolving_package_calls, call) else { return Ok(None) };
        self.resolve_call_to_definition(site)
    }

    /// The function of another file that a qualified call of the caller (`squad.Pick(…)`) reaches.
    // port: src/core/symbol-linker.ts#qualifiedFunctionLink@6c7ada3cfabe
    pub(crate) fn qualified_function_link(self, file: FileId, symbol: Text, name: Text) -> Res<Option<Link>> {
        let Some(call) = self.call_in(file, symbol, name)? else { return Ok(None) };
        Ok(self.written_call_link(file, symbol, call)?.filter(|link| link.target_file != file))
    }

    /// The function that a call of the caller reaches.
    // port: src/core/symbol-linker.ts#writtenCallLink@9868e109902d
    fn written_call_link(self, file: FileId, symbol: Text, call: &'m CallInfo) -> Res<Option<Link>> {
        Ok(self.guarded_link(Site::new(file, symbol, call, false))?.filter(is_call))
    }

    /// The function that a bare call reaches which the file neither defines nor imports: one of another file of its package.
    // port: src/core/symbol-linker.ts#packageFunctionLink@b42a7c465f8e
    pub(super) fn package_function_link(self, file: FileId, symbol: Text, name: Text) -> Res<Option<Link>> {
        Ok(self.guarded_link(Site::unwritten(file, symbol, name, 0))?.filter(is_call))
    }

    /// What a function gives that is called through a path of modules (`cup::draw()`). `from` is that one call.
    // port: src/core/symbol-linker.ts#pathFunctionResult@8cb228f82f03
    pub(crate) fn path_function_result(self, place: Place, from: Text, awaited: bool) -> Res<Option<Point>> {
        let run = self.run;
        let Some(rule) = run.facts_for(run.language_of(place.file)).and_then(|facts| facts.path_call_types_need_scope) else { return Ok(None) };
        let (separator, from) = (run.text(rule.of(run.model()).separator), run.texts.get(from));
        let Some((name, _)) = from.split_once('(') else { return Ok(None) };
        if separator.is_empty() || !name.contains(separator) || name.contains('.') || closing_paren(from, name.len()) != Some(from.len() - 1) {
            return Ok(None);
        }
        let Some(name) = run.texts.find(name) else { return Ok(None) };
        let Some(call) = self.call_in(place.file, place.symbol, name)? else { return Ok(None) };
        let Some(link) = self.written_call_link(place.file, place.symbol, call)? else { return Ok(None) };
        match self.linked_def(&link)? {
            Some(def) => self.declared_result_point(link.target_file, Some(def), no_receiver(place.consumer), awaited),
            None => Ok(None),
        }
    }

    /// Whether the caller may mean the class by the path that it writes. `receiver_type` is that of the call.
    // port: src/core/symbol-linker.ts#pathCallInScope@831d9c72c810
    pub(crate) fn path_call_in_scope(self, file: FileId, receiver_type: Option<Text>, class: TypeRef) -> Res<bool> {
        let key = super::memo::PathScope { file, receiver_type, class };
        self.caches.rules.chains.path_scopes.get_or_try(key, || {
            let written = receiver_type.map_or("", |written| self.run.texts.get(written));
            Ok(self.path_in_scope(file, written, class)? || self.declaration_in_scope(file, receiver_type, class)?)
        })
    }

    /// How many functions of the file bear the name.
    // port: src/core/symbol-linker.ts#functionNameCount@9e1e3c1929fe
    pub(crate) fn function_name_count(self, file: FileId, name: Text) -> Res<u32> {
        Ok(self.functions_named(file, name).len() as u32)
    }

    /// The function of the file that a bare call at the head of a chain links to, where the file has more than one of the name.
    /// The calls of the name on the line of the chain say it, or else all of the caller; they have to agree. `None` leaves it
    /// to the one in the index.
    // port: src/core/symbol-linker.ts#linkedHeadDef@8498d8fb5296
    pub(super) fn linked_head_def(self, file: FileId, symbol: Text, name: Text) -> Res<Option<SymbolDef>> {
        if self.function_name_count(file, name)? < 2 || self.symbol_in(file, name)?.is_none_or(|named| named.name != name) {
            return Ok(None);
        }
        let Some(caller) = self.enclosing_callable(file, symbol)? else { return Ok(None) };
        let written = caller.of(self.run.model()).calls.of(self.run.model());
        let of_name = |call: &&CallInfo| call.name == name && matches!(call.kind, CallInfoKind::Internal | CallInfoKind::CrossFile);
        if !written.iter().any(|call| of_name(&call)) {
            return Ok(None);
        }
        let on_line = self.calls_on_chain_line(file, symbol, written).find(of_name).map(|call| call.line);

        let calls = &self.caches.calls;
        let Some(_open) = guards::open(&calls.resolving_package_calls, PackageCall { file, symbol, name, in_chain: false }) else { return Ok(None) };
        let key = super::memo::LinkedHead { file, symbol, name, line: on_line };
        self.caches.rules.chains.linked_heads.get_or_try(key, || {
            let mut found: Option<SymbolDef> = None;
            for call in written.iter().filter(of_name).filter(|call| on_line.is_none_or(|line| call.line == line)) {
                let link = self.resolve_call_to_definition(Site::new(file, symbol, call, false))?;
                let Some(link) = link.filter(|link| is_call(link) && link.target_file == file) else { return Ok(None) };
                let def = self.linked_def(&link)?.filter(|def| def.name == name && found.is_none_or(|found| found.line == def.line));
                let Some(def) = def else { return Ok(None) };
                found = Some(def);
            }
            Ok(found)
        })
    }

    /// The function that a call by the bare name reaches in another file: one that an import brings in, or that the files of
    /// the language share. The call is one of the caller, or, for a function that is written in place, of the ones around it.
    // port: src/core/symbol-linker.ts#importedFunctionLink@9a541cfd1dc6
    pub(crate) fn imported_function_link(self, file: FileId, symbol: Text, name: Text) -> Res<Option<Link>> {
        let Some((symbol, call)) = self.call_of_import(file, symbol, name)? else { return Ok(None) };
        let calls = &self.caches.calls;
        let Some(_open) = guards::open(&calls.resolving_package_calls, PackageCall { file, symbol, name, in_chain: false }) else { return Ok(None) };
        let link = self.resolve_call_to_definition(Site::new(file, symbol, call, false))?;
        Ok(link.filter(|link| is_call(link) && link.target_file != file))
    }

    /// The call for `imported_function_link`, with the name of the function that writes it.
    fn call_of_import(self, file: FileId, symbol: Text, name: Text) -> Res<Option<(Text, &'m CallInfo)>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let is_own = self.function_name_count(file, name)? > 0;
        // What an include brings in is called as a function of the file is.
        let mut shared = !is_own && (imports_share_scope(run, language) || run.states(language, |facts| facts.directory_names_shared));
        if !shared && !is_own && self.symbol_in(file, name)?.is_none() {
            let consumer = consumer_of(run, symbol);
            if consumer == Text::EMPTY || self.member_symbol(TypeRef { name: consumer, file }, name)?.is_none() {
                shared = self.in_scope_member(file, name, false)?.is_some();
            }
        }
        let behind = run.texts.keep(&[".", run.texts.get(name)].concat());
        let written = |function: Id<FunctionInfo>| -> Res<Option<&'m CallInfo>> {
            let calls = function.of(model).calls;
            let reaches = |call: &&CallInfo| call.kind == CallInfoKind::CrossFile || (shared && call.kind == CallInfoKind::Internal);
            let bare = self.calls_written(calls, name)?.iter().map(|call| call.of(model)).find(reaches);
            if bare.is_some() {
                return Ok(bare);
            }
            // The head of a chain has the name alone where the row keeps the namespace before it.
            let through = |call: &&CallInfo| {
                reaches(call) && receiver_namespace(run.text(call.name), call.receiver_type.map(|path| run.text(path)), run.texts.get(name)).is_some()
            };
            Ok(self.calls_written(calls, behind)?.iter().map(|call| call.of(model)).find(through))
        };
        let Some(caller) = self.enclosing_callable(file, symbol)? else { return Ok(None) };
        if let Some(call) = written(caller)? {
            return Ok(Some((symbol, call)));
        }
        // A caller that is seen without the locals of its other blocks is a copy, which stands inside of nothing.
        let scopes = self.nested_scopes_of(file).filter(|_| self.sees_all_locals(symbol, caller));
        let mut around = scopes.and_then(|scopes| scopes.nodes.iter().find(|node| node.function == caller)?.parent);
        while let Some((scopes, at)) = scopes.zip(around) {
            let node = &scopes.nodes[at as usize];
            if let Some(call) = written(node.function)? {
                let own = Text::from(node.function.of(model).name);
                let name = node.class.map_or(own, |class| run.texts.keep(&[run.texts.get(class), ".", run.texts.get(own)].concat()));
                return Ok(Some((name, call)));
            }
            around = node.parent;
        }
        let setup = run.texts.keep("<setup>");
        let (from, to) = (caller.of(model).line, caller.of(model).end_line);
        let holds = |function: &Id<FunctionInfo>| *function != caller && function.of(model).line <= from && to <= function.of(model).end_line;
        let Some(setup_function) = self.functions_named(file, setup).find(holds) else { return Ok(None) };
        Ok(written(setup_function)?.map(|call| (setup, call)))
    }

    /// The definition that a bare call reaches: a function of the caller's file, else the one that it imports.
    // port: src/core/symbol-linker.ts#calledFunction@5889f78e3e73
    pub(super) fn called_function(self, file: FileId, symbol: Text, name: Text) -> Res<Option<Defined>> {
        let linked = self.linked_head_def(file, symbol, name)?;
        if let Some(own) = self.or_in_file(linked, file, name)? {
            return Ok(Some(Defined::of(file, own)));
        }
        let Some(link) = self.imported_function_link(file, symbol, name)? else { return Ok(None) };
        Ok(self.linked_def(&link)?.map(|def| Defined::of(link.target_file, def)))
    }

    /// What the function gives that the file imports: one a module exports, or that an include brings in.
    // port: src/core/symbol-linker.ts#importedFunctionResult@730245e1faaa
    pub(super) fn imported_function_result(self, place: Place, head: Segment, awaited: bool) -> Res<Option<Point>> {
        let Some(link) = self.imported_function_link(place.file, place.symbol, head.name)? else { return Ok(None) };
        let def = match self.linked_def(&link)? {
            Some(def) => Some(self.overloads_taking_count(place.file, place.symbol, Defined::of(link.target_file, def), head.args)?),
            None => None,
        };
        self.result_point(link.target_file, def, no_receiver(place.consumer), awaited)
    }

    /// What a function gives that the caller's own file has outside of every class. A member of the caller's class comes before
    /// it, and so does a parameter or a local of the name.
    // port: src/core/symbol-linker.ts#sameFileFunctionResult@a74679465773
    pub(super) fn same_file_function_result(self, place: Place, head: Segment, awaited: bool) -> Res<Option<Point>> {
        let (model, Place { file, symbol, consumer }, name) = (self.run.model(), place, head.name);
        let linked = self.linked_head_def(file, symbol, name)?;
        let Some(def) = self.or_in_file(linked, file, name)? else { return Ok(None) };
        if consumer != Text::EMPTY && self.member_symbol(TypeRef { name: consumer, file }, name)?.is_some() {
            return Ok(None);
        }
        if let Some(caller) = self.enclosing_callable(file, symbol)? {
            let bound = caller.of(model).params.of(model).iter().any(|param| param.name == name);
            if bound || self.locals_in_sight(symbol, caller).any(|local| local.name == name) {
                return Ok(None);
            }
        }
        let def = self.overloads_taking_count(file, symbol, Defined::of(file, def), head.args)?;
        self.result_point(file, Some(def), no_receiver(consumer), awaited)
    }

    /// Whether the caller stands in a class that has no such member, by itself or from a base.
    // port: src/core/symbol-linker.ts#ownClassLacks@1f47d3340c94
    pub(super) fn own_class_lacks(self, file: FileId, consumer: Text, name: Text) -> Res<bool> {
        Ok(self.own_class(file, consumer) && self.find_method_in_class(consumer, file, name, Some(file), MemberSide::Instance, false)?.is_none())
    }

    /// Whether the arguments of the call cannot be given to the function of the file that has the name. `false` where the
    /// language compares no types.
    // port: src/core/symbol-linker.ts#argumentsMisfit@2ec8fba52f1f
    pub(super) fn arguments_misfit(self, place: Place, head: Segment) -> Res<bool> {
        let (run, model, Place { file, symbol, .. }) = (self.run, self.run.model(), place);
        let calls = run.loaded_facts_for(run.language_of(file)).and_then(|facts| facts.calls);
        if calls.is_none_or(|calls| calls.of(model).has.get(model, CallFactsHas::OverloadTypeKey).is_none()) {
            return Ok(false);
        }
        let Some(caller) = self.enclosing_callable(file, symbol)? else { return Ok(false) };
        let says_arguments = |call: &CallInfo| call.name == head.name && call.arg_kinds(model).is_some_and(|kinds| !kinds.is_empty());
        if !caller.of(model).calls.of(model).iter().any(says_arguments) {
            return Ok(false);
        }
        let Some(def) = self.symbol_in(file, head.name)? else { return Ok(false) };
        match self.function_of_def(file, *def)? {
            Some(_) => outside!(19667),
            None => Ok(false),
        }
    }
}
