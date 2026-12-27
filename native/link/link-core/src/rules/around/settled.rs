//! What a link that a rule found is led on to: the constructor, the class of the name that is meant, the member that the
//! caller can reach.

use crate::catalogs::class_catalog::own_constructor;
use crate::classes::declaration::is_type_part;
use crate::classes::plain_symbol;
use crate::link::relation_for_strategy;
use crate::rules::classes::behind_new;
use crate::tables::{class_key, twins_known_by_owner, TwinSide};
use crate::{Cx, Link, Res, Site, TypeRef};
use link_api::Text;
use link_shared::written::is_word;
use model::{CallInfoConstruction, ClassInfo, Confidence, FileId, Id, SymbolLinkRelation, SymbolLinkStrategy};

impl<'m> Cx<'_, 'm> {
    /// The link moved, in its file, to this constructor of the class.
    // port: src/core/symbol-linker.ts#onConstructor@e7239dcc30d5
    pub(crate) fn on_constructor(self, link: Link, class: Text, (name, line): (Text, u32)) -> Res<Link> {
        let texts = &self.run.texts;
        let target_symbol = texts.keep(&format!("{}.{}", texts.get(class), texts.get(name)));
        let strategy = SymbolLinkStrategy::Constructor;
        Ok(Link { target_symbol, target_line: line, strategy, relation: relation_for_strategy(strategy), ..link })
    }

    /// The class of the name that the innermost function around the line declares in its own body.
    pub(crate) fn function_local_class(self, file: FileId, leaf: Text, line: u32) -> Res<Option<Id<ClassInfo>>> {
        let class = self.twins(file).function_local_class(self.run, leaf, line);
        Ok(class.and_then(|class| self.run.analysis(file).classes.id(class)))
    }

    /// A link to a member that its declaration keeps from the caller, whichever rule found it: the compiler takes the call, so
    /// another member runs. That is the one of the name in the only declaration of the type that the caller has in scope and
    /// whose member it may call. Without one, or with several, the call reaches no member of the project.
    // port: src/core/symbol-linker.ts#offHiddenMember@1f9ac244d6d7
    pub(crate) fn off_hidden_member(self, site: Site<'m>, link: Link) -> Res<Option<Link>> {
        let (run, model, file) = (self.run, self.run.model(), site.file);
        let Some(def) = self.tables.symbols.get(link.target_file, link.target_symbol).filter(|_| link.target_file != file) else { return Ok(Some(link)) };
        let restricted = self.rest_of(*def).restricted_to.and_then(Text::said);
        if restricted.is_none() || self.sees_restricted(file, link.target_file, restricted)? {
            return Ok(Some(link));
        }
        let symbol = plain_symbol(run.texts.get(link.target_symbol));
        let mut steps = symbol.split('.');
        let (type_name, member, deeper) = (steps.next().unwrap_or_default(), steps.next(), steps.next());
        let Some(class) = run.texts.find(type_name).filter(|class| self.tables.class_at.has(link.target_file, *class)) else { return Ok(Some(link)) };
        // Of two types of one name in the file the table answers for the last: the link may rest on the other's open member.
        if def.line != link.target_line {
            let is_open = |class: &ClassInfo| {
                let mut methods = class.methods.of(model).iter();
                methods.any(|method| Some(run.text(method.name)) == member && method.line == link.target_line && !model::says(method.restricted_to))
            };
            if self.class_parts_named(link.target_file).of(class).any(|class| is_open(class.of(model))) {
                return Ok(Some(link));
            }
        }
        // A bare `read(…)` states no type, and `Kickoff::new()` that led to `Whistle.new` none of the target's.
        let Some(member) = member.filter(|member| !member.is_empty() && deeper.is_none()) else { return Ok(None) };
        let name = run.texts.get(site.name);
        if !name.contains('.') || run.facts_for(run.language_of(file)).and_then(|facts| facts.path_call_types_need_scope).is_none() {
            return Ok(None);
        }
        let by_path = self.calls_by_path(site);
        let is_named = |name: &str| name.strip_prefix(type_name).and_then(|rest| rest.strip_prefix('.')) == Some(member);
        if by_path && !is_named(name) {
            return Ok(None);
        }
        let receiver_type = if by_path { site.receiver_type } else { Some(class) };
        let Some(symbol) = self.member_name(class, run.texts.keep(member)) else { return Ok(None) };
        let mut open = None;
        for other in self.namesake_files(class, file).iter().copied().filter(|other| *other != link.target_file) {
            let Some(found) = self.tables.symbols.get(other, symbol) else { continue };
            let reached = self.sees_restricted(file, other, self.rest_of(*found).restricted_to)?
                && self.is_nameable_from(other, class, file)?
                && self.path_call_in_scope(file, receiver_type, TypeRef { name: class, file: other })?;
            if reached && open.replace((other, found)).is_some() {
                return Ok(None);
            }
        }
        Ok(open.map(|(other, found)| Link {
            target_file: other,
            target_symbol: found.name,
            target_line: found.line,
            target_column: None,
            confidence: Some(Confidence::Inferred),
            via_type_file: link.via_type_file.map(|_| other),
            ..link
        }))
    }

    /// The class that the link stands on, or that whose member it stands on, where the name has twins and one of them holds
    /// the line of the link.
    // port: src/core/symbol-linker.ts#classAndMemberOf@f7cf2e22d884
    fn class_and_member_of(self, link: Link, twinned: impl Fn(Text) -> bool) -> Option<(Text, Option<Text>)> {
        let (texts, model) = (&self.run.texts, self.run.model());
        let symbol = plain_symbol(texts.get(link.target_symbol));
        let mut steps = symbol.split('.');
        let (class, member, deeper) = (steps.next()?, steps.next().filter(|member| !member.is_empty()), steps.next());
        let class = texts.find(class).and_then(Text::said).filter(|class| deeper.is_none() && twinned(*class))?;
        let holds = |class: &ClassInfo| match member {
            Some(_) => class.line <= link.target_line && link.target_line <= class.end_line,
            None => class.line == link.target_line,
        };
        self.class_parts_named(link.target_file).of(class).any(|class| holds(class.of(model))).then(|| (class, member.map(|member| texts.keep(member))))
    }

    /// A link to a class that its file declares twice, or to a member of one, moved to the declaration that the path of the
    /// call names: the rules that look up a bare name keep the last of the two. It stays where the path settles on none, or on
    /// one that declares no such member.
    // port: src/core/symbol-linker.ts#ontoWrittenTwin@a9b018d769ed
    pub(crate) fn onto_written_twin(self, site: Site<'m>, link: Link) -> Res<Link> {
        let (run, texts, file) = (self.run, &self.run.texts, link.target_file);
        if !twins_known_by_owner(run, run.language_of(file)) {
            return self.onto_arity_twin(site, link);
        }
        let Some((class, member)) = self.class_and_member_of(link, |name| self.twins(file).has(name)) else { return Ok(link) };
        let name = texts.get(site.name);
        let receiver = site.receiver_type.and_then(Text::said);
        // `new league.HomeTable.Entry(…)` that led to the constructor which the class states names the class, not a member
        // through it.
        let built = member.is_none_or(|member| member == class && name.rsplit('.').next() == Some(texts.get(class)));
        let before = || name.rsplit_once('.').map_or("", |(before, _)| before);
        let spelled = if built { name } else { site.receiver_type.map_or_else(before, |receiver| texts.get(receiver)) };
        let written: Vec<&str> = spelled.split('[').next().unwrap_or_default().split('.').collect();
        if !written.iter().all(|step| !step.is_empty() && step.chars().all(is_word)) {
            return Ok(link);
        }
        let written: Vec<Text> = written.into_iter().map(|step| texts.keep(step)).collect();
        // The path must name the class itself, by its name or by the one that an import gives it: `e.show` says nothing of the
        // class of `e`.
        let last = written.last().copied().unwrap_or(Text::EMPTY);
        if last != class && !(written.len() == 1 && self.import_rename(last, site.file)?.is_some_and(|(_, exported)| exported == class)) {
            return Ok(link);
        }
        let named = |side| self.twin_as_written((site.file, Some(site.line)), &written, TypeRef { name: class, file }, side, None);
        let classes = run.analysis(file).classes.of(run.model());
        let Some(member) = member else {
            let twin = named(TwinSide::Class)?.map(|twin| classes[twin as usize].line);
            return Ok(Link { target_line: twin.unwrap_or(link.target_line), ..link });
        };
        let sides: &[TwinSide] = if built || receiver.is_some() { &[TwinSide::Class] } else { &[TwinSide::Object, TwinSide::Class] };
        for side in sides {
            let Some(twin) = named(*side)? else { continue };
            let key = class_key(run, &classes[twin as usize]);
            let of_class = |symbol: Option<Text>| symbol.and_then(|symbol| self.tables.symbols.get(file, symbol));
            // What builds a class that states no constructor of its own reaches the class.
            let def =
                of_class(self.class_level_key(key, member)).or_else(|| of_class(self.member_name(key, member))).or_else(|| of_class(built.then_some(key)));
            let Some(def) = def else { continue };
            self.settle_twin(file, def.line);
            if def.line == link.target_line {
                return Ok(link);
            }
            return Ok(Link { target_symbol: def.name, target_line: def.line, target_column: None, ..link });
        }
        Ok(link)
    }

    /// [`Cx::onto_written_twin`] where the number of type arguments says which class is meant: in what builds one
    /// (`new Outcome<Club>(…)`), a member called on the class (`Outcome.Won()`), a type argument (`Find<Outcome<Club>>()`). What
    /// builds a class without a constructor reaches the class itself. A member that the class lacks leaves the link.
    // port: src/core/symbol-linker.ts#ontoArityTwin@99cbeea97618
    fn onto_arity_twin(self, site: Site<'m>, link: Link) -> Res<Link> {
        let (run, texts) = (self.run, &self.run.texts);
        let Some((class, member)) = self.class_and_member_of(link, |name| self.tables.arity_twins.has(name)) else { return Ok(link) };
        let built = member.is_none_or(|member| member == class);
        let name = texts.get(site.name);
        // The word is taken off as it is written, not in another case.
        let head = if name.starts_with("new") { behind_new(name).unwrap_or(name) } else { name };
        let spelled = if link.strategy == SymbolLinkStrategy::TypeArgument {
            let end = head.rfind('>').unwrap_or_else(|| head.char_indices().last().map_or(0, |(at, _)| at));
            Some(head.get(head.find('<').map_or(0, |at| at + 1)..end).unwrap_or_default())
        } else if built {
            Some(head)
        } else if site.receiver_type.and_then(Text::said).is_some() {
            None
        } else {
            Some(head.rsplit_once('.').map_or("", |(before, _)| before))
        };
        let Some(twin) = self.arity_twin(site.file, Some(site.line), spelled, link.target_file, class) else { return Ok(link) };
        let info = self.class_info(twin);
        // It is on the class that is meant, at the overload which the rule chose.
        if link.target_file == twin.file && info.is_some_and(|class| class.line <= link.target_line && link.target_line <= class.end_line) {
            self.settle_twin(link.target_file, link.target_line);
            return Ok(link);
        }
        let of_twin = |symbol: Option<Text>| symbol.and_then(|symbol| self.tables.symbols.get(twin.file, symbol)).map(|def| (def.name, def.line));
        // The first constructor stands for the class until an overload is chosen, as for a class without a namesake.
        let constructor = info.filter(|_| built).and_then(|class| own_constructor(run, class, run.language_of(link.target_file), true));
        let found = match (constructor, member) {
            (Some(constructor), _) => {
                let known = of_twin(self.member_name(twin.name, constructor.name.into()));
                let made = || texts.keep(&[texts.get(class), ".", run.text(constructor.name)].concat());
                Some((known.map_or_else(made, |(name, _)| name), constructor.line))
            }
            (None, Some(member)) if !built => of_twin(self.class_level_key(twin.name, member)).or_else(|| of_twin(self.member_name(twin.name, member))),
            _ => of_twin(Some(twin.name)),
        };
        let Some((target_symbol, target_line)) = found else { return Ok(link) };
        self.settle_twin(twin.file, target_line);
        if target_line == link.target_line && twin.file == link.target_file {
            return Ok(link);
        }
        // The caller's own file declares only the namesake: the class of another file is as certain as any that its name found.
        let away = twin.file != site.file && link.target_file == site.file && link.confidence == Some(Confidence::Extracted);
        let confidence = if away { Some(Confidence::Inferred) } else { link.confidence };
        Ok(Link { target_file: twin.file, target_symbol, target_line, target_column: None, confidence, ..link })
    }

    /// The link of a call that is no literal, off a type that no call of its name builds: to the twin of the name that the file
    /// declares for another build, where a call builds that one; else to the function of the name that the file declares beside
    /// the type (`fn Club(id: u32) -> Club`), where the caller may name it; else none. The name means something else there, a
    /// variant that everything of an enum brings (`use Found::*; Club(id)`).
    // port: src/core/symbol-linker.ts#onBuiltType@19e2eebbeb2c
    pub(crate) fn on_built_type(self, site: Site<'m>, link: Link) -> Res<Option<Link>> {
        let (run, model, file) = (self.run, self.run.model(), link.target_file);
        if site.call.construction(model) == Some(CallInfoConstruction::Literal) {
            return Ok(Some(link));
        }
        let declared = || self.class_parts_named(file).of(link.target_symbol).map(|class| class.of(model)).filter(|class| !is_type_part(run, class));
        if !declared().any(|class| class.line == link.target_line && class.call_builds.is_some()) {
            return Ok(Some(link));
        }
        let moved = Link { target_column: None, ..link };
        if let Some(twin) = declared().find(|class| class.call_builds.is_none()) {
            return Ok(Some(Link { target_line: twin.line, ..moved }));
        }
        let scopes = self.nested_scopes_of(file);
        for function in self.functions_named(file, link.target_symbol).rev() {
            let inner = scopes.is_some_and(|scopes| scopes.nodes.iter().any(|node| node.function == function && node.parent.is_some()));
            let function = function.of(model);
            if !inner && self.sees_restricted(site.file, file, function.restricted_to.map(Text::from))? {
                let (relation, strategy) = (SymbolLinkRelation::Calls, SymbolLinkStrategy::Direct);
                return Ok(Some(Link { target_line: function.line, relation, strategy, ..moved }));
            }
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests;
