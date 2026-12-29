//! What the class that a route belongs to gives the inherited handler of the route.

use super::RouteLinks;
use crate::calls::guards;
use crate::tables::{bare_class_name, ClassEntry};
use crate::{Link, Res, Site, TypeRef};
use link_api::Text;
use link_shared::written::is_one_word;
use model::{CallInfo, ClassInfo, Confidence, FunctionInfo, LanguagePluginManifestOwnObjectWords, List, Str, SymbolLinkStrategy};

/// The class that a route belongs to, and the class around the route whose method handles it.
#[derive(Clone, Copy)]
struct Owner<'m> {
    name: Text,
    entry: ClassEntry,
    class: Option<&'m ClassInfo>,
    host: &'m ClassInfo,
    /// What the language writes before a member of the current object.
    words: Option<&'m LanguagePluginManifestOwnObjectWords>,
}

impl<'m> RouteLinks<'_, '_, 'm> {
    /// What the class of the route overrides of what its inherited handler calls on itself: a route that `MatchController` serves
    /// through the `GetById` of `RestController`, which calls the abstract `GetResourceById`, reaches
    /// `MatchController.GetResourceById`, and never that of another subclass. Before them the body of the class itself: what it
    /// states there (`queryset = Club.objects.all()`) is what the handlers it inherits serve.
    // port: src/core/symbol-linker.ts#ownerOverrideLinks@c17d1a21fb46
    pub(in crate::calls) fn owner_override_links(&self, owner: Text, handler: Text) -> Res<Vec<Link>> {
        let (cx, run, model, line) = (self.cx, self.cx.run, self.cx.run.model(), self.route.line);
        let written = run.texts.get(handler);
        let handler = run.texts.keep(written.rsplit(['#', '.']).next().unwrap_or(written));
        let is_handler = |method: &&FunctionInfo| Text::from(method.name) == handler;
        let is_host = |class: &&ClassInfo| {
            run.class_name(class) != owner && class.line <= line && line <= class.end_line && class.methods.of(model).iter().any(|method| is_handler(&method))
        };
        let host = run.analysis(self.file).classes.of(model).iter().find(is_host);
        let entry = cx.class_entry_for(cx.tables.class_catalog.get(owner), self.file, None);
        let Some(entry) = entry.filter(|entry| entry.count == 1) else { return Ok(Vec::new()) };
        let class = cx.class_info(TypeRef { name: owner, file: entry.file });
        let body = class.map(|class| self.link(owner, (entry.file, owner, class.line), Confidence::Inferred, SymbolLinkStrategy::RouteOverride));
        let Some(host) = host else {
            // A handler that the framework gives (the `create` of a viewset): no method of the project serves the route, so the
            // body of the class is all that it states.
            let declared = class.is_some_and(|class| class.methods.of(model).iter().any(|method| is_handler(&method)))
                || cx.instance_member(TypeRef { name: owner, file: entry.file }, handler, None)?.is_some();
            return Ok(body.filter(|_| !declared).into_iter().collect());
        };
        let mut handlers = host.methods.of(model).iter().filter(is_handler);
        let on_line = handlers.clone().find(|method| method.line <= line && line <= method.end_line);
        let Some(action) = on_line.or_else(|| handlers.next()) else { return Ok(Vec::new()) };
        let mut links: Vec<Link> = body.into_iter().collect();
        let words = run.facts_for(run.language_of(self.file)).and_then(|stated| stated.own_object_words).map(|words| words.of(model));
        for call in action.calls.of(model) {
            links.extend(self.of_owner(Owner { name: owner, entry, class, host, words }, handler, call)?);
        }
        Ok(links)
    }

    /// What a call of the inherited handler means for the class of the route.
    fn of_owner(&self, owner: Owner<'m>, handler: Text, call: &'m CallInfo) -> Res<Option<Link>> {
        let (cx, run) = (self.cx, self.cx.run);
        if let Some(handed) = self.handed_to_field(owner, call) {
            // The class of the route writes the type, so its imports say which class it is.
            let written_in = guards::set_then_empty(&cx.caches.calls.receiver_written_in, owner.entry.file);
            let link = (self.resolve)(Site { receiver_type: Some(run.texts.keep(handed)), ..Site::new(self.file, self.symbol, call, false) })?;
            drop(written_in);
            let Some(link) = link else { return Ok(None) };
            return self.with_type_arguments(Link { strategy: SymbolLinkStrategy::RouteOverride, ..link }, handed, owner).map(Some);
        }
        let own = self.behind_word(run.text(call.name), owner.words.map(|words| words.methods));
        let Some(name) = Some(own).filter(|name| is_one_word(name)).and_then(|name| run.texts.find(name)).filter(|name| *name != handler) else {
            return Ok(None);
        };
        if !owner.host.methods.of(run.model()).iter().any(|method| Text::from(method.name) == name) {
            return Ok(None);
        }
        let of_class = cx.instance_member(TypeRef { name: owner.name, file: owner.entry.file }, name, None)?;
        let of_host = run.texts.member(run.class_name(owner.host), name);
        let Some(hit) = of_class.filter(|hit| hit.symbol != of_host) else { return Ok(None) };
        let link = Link { source_line: call.line, ..self.link(call.name.into(), hit, Confidence::Inferred, SymbolLinkStrategy::RouteOverride) };
        self.with_type_arguments(link, run.texts.get(owner.name), owner).map(Some)
    }

    /// The name without the word that it begins with, where that is one of these: `rest` of `this.rest`.
    // port: src/core/symbol-linker.ts#behindWord@9cf2f2109ca5
    fn behind_word<'t>(&self, name: &'t str, words: Option<List<Str>>) -> &'t str {
        let run = self.cx.run;
        let words = words.map_or(&[][..], |words| words.of(run.model()));
        words.iter().find_map(|word| name.strip_prefix(run.text(*word))?.strip_prefix('.')).unwrap_or(name)
    }

    /// The type that the class of the route hands its base for the field that a call is made on: `_factory.All()`.
    fn handed_to_field(&self, owner: Owner<'m>, call: &CallInfo) -> Option<&'m str> {
        let (cx, run) = (self.cx, self.cx.run);
        let on_field = self.behind_word(run.text(call.name), owner.words.map(|words| words.fields));
        let (field, _) = on_field.split_once('.').filter(|(field, method)| is_one_word(field) && is_one_word(method))?;
        let class = owner.class?;
        if bare_class_name(run.text(class.extends?)) != run.texts.get(run.class_name(owner.host)) {
            return None;
        }
        cx.handed_type(class, owner.host, run.texts.find(field)?).filter(|handed| !handed.is_empty())
    }

    /// The link, with the types that the class of its target is used with where a value of the written type is called.
    fn with_type_arguments(&self, link: Link, written: &str, owner: Owner) -> Res<Link> {
        let types = self.cx.type_arguments_at(written, owner.entry.file, link.target_file, link.target_symbol)?;
        let type_args = types.map(|types| self.cx.caches.calls.keep_type_arguments(types.into()));
        Ok(Link { type_args: type_args.or(link.type_args), ..link })
    }
}
