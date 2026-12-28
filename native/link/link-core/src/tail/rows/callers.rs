//! Which of several functions of one name makes a link, and which of them it reaches.

use super::folded::{via_of, Via};
use super::nested_twins::Namesakes;
use crate::classes::declaration::is_constructor;
use crate::tail::fanouts::requirement::{states_parameters_of, Same};
use crate::tail::{LinkId, LinkSet, Links};
use crate::{Cx, Link, Res};
use link_api::{NumberSet, PerFile, Text};
use model::{Confidence, FileId, FunctionInfo, Id, Num, SymbolLinkStrategy};

/// A call without the overload that makes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct CallKey {
    source: (FileId, Text),
    /// The class of the caller by its own key, where its number of type parameters tells it from a namesake of the file.
    counted: Option<Text>,
    target: (FileId, Text),
    name: Text,
    line: Option<u32>,
    column: Option<Num>,
    /// An inherited method that is reached on two classes (a local with a type in each branch) is two calls: each moves onto
    /// the member of its class.
    via: Via,
}

/// What the dedupe knows of a link that one of several namesakes makes: the id of that caller, and how its rows fold.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Held {
    pub(super) id: Text,
    pub(super) row: Row,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Row {
    /// A call of its own.
    Own,
    /// It stands beside the settled row of a sibling and never beside that of its own overload.
    Guess,
    /// It only repeats a settled row to its callee, whichever overload holds that one.
    Repeat,
}

pub(super) struct Callers<'r, 'm> {
    cx: Cx<'r, 'm>,
    namesakes: PerFile<Namesakes>,
    /// The calls that the value flow links to one of several namesakes in another file.
    handed: NumberSet<CallKey>,
}

impl<'r, 'm> Callers<'r, 'm> {
    pub(super) fn new(cx: Cx<'r, 'm>, links: &Links) -> Self {
        let mut callers = Callers { cx, namesakes: PerFile::default(), handed: NumberSet::default() };
        for (_, link) in links.iter() {
            if link.strategy == SymbolLinkStrategy::ValueFlow && link.target_file != link.source_file && callers.reaches_twin(link) {
                callers.handed.insert(callers.call_key(link, false));
            }
        }
        callers
    }

    fn namesakes(&self, file: FileId) -> &Namesakes {
        self.namesakes.of(self.cx.run, file, || Namesakes::of(self.cx, file))
    }

    /// The final id of the namesake that makes the link, `None` where the names of the file tell its callers apart. It is
    /// `callerTwin` of `linkFiles` (line 1022).
    pub(super) fn caller_twin(&self, link: &Link) -> Option<Text> {
        let namesakes = self.namesakes(link.source_file);
        if !namesakes.any {
            return None;
        }
        if let Some(nested) = &namesakes.nested {
            let texts = &self.cx.run.texts;
            let class = texts.get(link.source_symbol).split('.').next().unwrap_or("");
            if !nested.names.has_text(texts, class) && !nested.target_inside_caller(self.cx, link) {
                return None;
            }
        }
        self.told_apart(link)
    }

    /// The final id of the caller by its place, where that is not its name.
    fn told_apart(&self, link: &Link) -> Option<Text> {
        let id = self.cx.function_containing(link.source_file, link.source_symbol, link.source_line, link.source_column.map(Num::get));
        (id != link.source_symbol).then_some(id)
    }

    /// Whether the target is one of several functions of its file that bear one name, and its final id is not that name (the
    /// `const kickoff = () => …` of a block beside the module's `kickoff`): its line says which, so one caller that reaches both
    /// keeps two links. Another file reaches a nested function only as a value that it was handed: the value flow says which,
    /// and what another step says of the same call and name is told apart with it. It is `twinTarget` of `linkFiles` (line 1038).
    pub(super) fn reaches_twin(&self, link: &Link) -> bool {
        let is_handed = || link.strategy == SymbolLinkStrategy::ValueFlow || self.handed.contains(&self.call_key(link, false));
        if link.target_file != link.source_file && !is_handed() {
            return false;
        }
        let id = || self.cx.function_symbol(link.target_file, link.target_symbol, link.target_line, link.target_column.map(Num::get));
        self.namesakes(link.target_file).any && id() != link.target_symbol
    }

    /// Whether several functions of the name start on the line of the target.
    pub(super) fn shares_target_line(&self, link: &Link) -> bool {
        self.namesakes(link.target_file).any && self.cx.functions_at(link.target_file, link.target_symbol, link.target_line) > 1
    }

    /// The key of the class that holds the member at the line, where its number of type parameters tells it from a namesake of the
    /// file: `Outcome.Log` and `Outcome<T>.Log` are two callers and two callees of one id. It is `countTwinOf` of `linkFiles`
    /// (line 1125).
    pub(super) fn counted_class(&self, file: FileId, symbol: Text, line: u32) -> Option<Text> {
        let texts = &self.cx.run.texts;
        let name = texts.get(symbol).split_once('.').map_or(Some(symbol), |(class, _)| texts.find(class))?;
        let key = self.cx.count_twin_at(file, name, line);
        (key != name).then_some(key)
    }

    /// The key of the call, with the line of its target where that says which one it is. It is `callKeyOf` of `linkFiles` (line
    /// 1133).
    pub(super) fn call_key(&self, link: &Link, pinned: bool) -> CallKey {
        CallKey {
            source: (link.source_file, link.source_symbol),
            counted: self.counted_class(link.source_file, link.source_symbol, link.source_line),
            target: (link.target_file, link.target_symbol),
            name: link.call_name,
            line: pinned.then_some(link.target_line),
            column: link.target_column,
            via: via_of(link),
        }
    }

    /// The overload of the caller that holds the link: two overloads of one caller that reach one callee are two calls, each
    /// a row of its own, never one folded into that of the other. `None` where the caller has one declaration, or overloads
    /// that the ids do not tell apart.
    ///
    /// The overloads stay one caller for a [`Row::Guess`]: a tie that rests on one overload and not on the class itself. And
    /// they do for a link that would only [`Row::Repeat`]: an ambiguous one, a fan-out from a requirement whose parameters the
    /// body does not state, and the tie of a constructor on a callee that takes any number, which a language takes last of
    /// the overloads that fit (`base(message)` fits `(string)` and `(string, params object[])` alike; the sibling's
    /// `base(message, args)` is the second's caller).
    ///
    /// Two more only repeat where the lines of a class are no block: a guess that rests on the very overload that a sibling
    /// settled on; and, for a constructor that is written by a keyword (`New`) as well, a pick among overloads for a call whose
    /// arguments the reading did not count. It is `overloadCaller` of `linkFiles` (line 1068).
    pub(super) fn overload_caller(&self, links: &Links, overloaded: &LinkSet, at: LinkId) -> Res<Option<Held>> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let link = links.get(at);
        let language = run.language_of(link.source_file);
        if !run.states(language, |stated| stated.overloaded_members) {
            return Ok(None);
        }
        let mut declarations = cx.method_overloads(link.source_file).of(link.source_symbol);
        let Some(first) = declarations.clone().next() else { return Ok(None) };
        // Overloads that the ids do not tell apart are one caller.
        let Some(id) = self.told_apart(link) else { return Ok(None) };
        let held = |row| Ok(Some(Held { id, row }));
        // The members of two anonymous instances are no overloads: what each calls, however sure, is its own.
        let of_instance = |id: Id<FunctionInfo>| {
            let method = id.of(model);
            method.local_to(model).is_some() && method.line <= link.source_line && link.source_line <= method.end_line
        };
        if declarations.any(of_instance) {
            return held(Row::Own);
        }
        let method = first.of(model);
        let (name, symbol) = (run.text(method.name), run.texts.get(link.source_symbol));
        let class_name = symbol.len().checked_sub(name.len() + 1).and_then(|end| run.texts.find(&symbol[..end]));
        let mut parts = class_name.into_iter().flat_map(|name| cx.class_parts_named(link.source_file).of(name)).map(|class| class.of(model));
        let owner = parts.find(|class| class.methods.place_of(first).is_some());
        let constructs = method.is_constructor(model).is_some() || owner.is_some_and(|owner| is_constructor(run, method, owner));
        let lexical = run.states(language, |stated| stated.lexical_class_ranges);
        if link.overloads_fit.is_some_and(|fit| fit.get() != 0) && !self.rests_on_class(link) {
            return held(if !lexical || (constructs && self.lands_on_variadic(link)) { Row::Repeat } else { Row::Guess });
        }
        let chosen = overloaded.contains(at);
        if chosen && lexical && !constructs {
            return held(Row::Own);
        }
        if link.strategy == SymbolLinkStrategy::InterfaceFanout {
            return held(if self.answers_requirement(link)? { Row::Own } else { Row::Repeat });
        }
        if link.confidence == Some(Confidence::Ambiguous) {
            return held(Row::Repeat);
        }
        let class_named = owner.is_some_and(|owner| {
            let class = run.texts.get(run.class_name(owner));
            name == class || class.strip_suffix(name).is_some_and(|before| before.ends_with("::"))
        });
        let made = if chosen && (!lexical || (constructs && !class_named)) { links.call_made_for(cx, at) } else { None };
        held(if made.is_some_and(|call| call.of(model).arg_count.is_none()) { Row::Repeat } else { Row::Own })
    }

    /// Whether a tie among constructors rests on their class, which the call names for certain, and not on one of them. It is
    /// `restsOnClass` of `linkFiles` (line 1048).
    fn rests_on_class(&self, link: &Link) -> bool {
        link.confidence != Some(Confidence::Ambiguous) && self.cx.tables.class_at.has(link.target_file, link.target_symbol)
    }

    /// Whether the callee takes any number of arguments.
    // port: src/core/symbol-linker.ts#landsOnVariadic@20a386877e48
    fn lands_on_variadic(&self, link: &Link) -> bool {
        let model = self.cx.run.model();
        self.cx.member_declared_at(link.target_file, link.target_symbol, link.target_line).is_some_and(|callee| {
            let callee = callee.of(model);
            callee.variadic(model) == Some(true) || callee.params.of(model).iter().any(|param| param.variadic(model) == Some(true))
        })
    }

    /// Whether the body that a link of a fan-out lands on says that it implements the very requirement where the link starts, so
    /// that a second requirement of the name which reaches it is a row of its own. In a language without overloads a class has
    /// one body for all of them (the overload signatures of TypeScript); elsewhere the parameters of the body state it.
    // port: src/core/symbol-linker.ts#answersRequirement@4aa2079b7edd
    fn answers_requirement(&self, link: &Link) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let language = run.language_of(link.target_file);
        if run.call_facts(language).is_some_and(|calls| calls.no_overloads == Some(true)) {
            return Ok(true);
        }
        let requirement = cx.member_declared_at(link.source_file, link.source_symbol, link.source_line);
        let body = cx.member_declared_at(link.target_file, link.target_symbol, link.target_line);
        let Some((requirement, body)) = requirement.zip(body) else { return Ok(false) };
        let type_key = run.ask(language).calls().map_or(Ok(None), |calls| calls.overload_type_key())?;
        let labels_bind = run.facts_for(language).is_some_and(|stated| stated.binding_labels.is_some());
        Ok(states_parameters_of(run, requirement.of(model), body.of(model), Same { type_key, labels_bind }))
    }
}
