//! What the functions that declare a helper hand down: which functions of the file hold it, and under which names.

use super::callable_nesting::{span_holds, NestedScopes, ScopeNode};
use crate::groups::{add_once, Groups};
use crate::{Cx, Res};
use link_api::{Cached, NumberTable, Run, Text};
use link_shared::destructured_props;
use link_shared::written::is_word;
use model::{CallInfo, CallInfoPassed, FunctionInfo, Id, Model, Num, ValueCell, ValueFlowFact};
use std::rc::Rc;

/// How many calls that state nothing a helper may be handed through, and how many where a declarer writes its name as an
/// argument or an attribute.
const HANDS_DOWN_HOPS: u32 = 2;
const HANDS_DOWN_HOPS_NAMED: u32 = 3;

/// The names that hold the helper in one function. True where plain arguments and copies alone handed it there, so that a
/// call that hands the name on costs nothing.
type Holding = Vec<(Text, bool)>;

/// A function that a call in reach names.
struct Holder {
    /// The fewest calls that it is behind of those that state nothing.
    hops: u32,
    names: Holding,
}

/// A parameter that a call hands the helper to.
struct Handing {
    to: Id<FunctionInfo>,
    name: Text,
    free: bool,
}

/// What the functions hand down that declare a helper (`HandedReach`).
pub(crate) struct HandedReach {
    /// The last names that a call in reach names.
    reached: Vec<Text>,
    holders: NumberTable<Id<FunctionInfo>, Holder>,
    /// Whether every call of a function states another value ([`Cx::handed_other`]).
    other: Cached<Id<FunctionInfo>, bool>,
}

impl HandedReach {
    /// Whether the function holds the helper under the name.
    pub(crate) fn holds(&self, function: Id<FunctionInfo>, name: Text) -> bool {
        self.holders.get(function).is_some_and(|holder| free_in(&holder.names, name).is_some())
    }
}

/// The line and the name of a call, the place of an argument of it, and what stands there.
type Argument = (u32, Text, i32, Id<ValueCell>);

/// What the facts of one function say of values that stand in arguments and in objects.
#[derive(Default)]
pub(super) struct Handed {
    /// In the order of the lines and the names. An argument with a name is not here.
    arguments: Box<[Argument]>,
    /// By an object and the name of its member: what is copied into it.
    members: Box<[(Text, Text, Id<ValueCell>)]>,
}

impl Handed {
    fn of(function: &FunctionInfo, model: &Model) -> Self {
        let (mut arguments, mut members) = (Vec::new(), Vec::new());
        for fact in function.value_flow.map_or(&[][..], |facts| facts.of(model)) {
            match fact {
                ValueFlowFact::Arg(arg) => {
                    let arg = arg.of(model);
                    if arg.name.is_none() {
                        arguments.push((arg.line, arg.call.into(), arg.index, arg.from));
                    }
                }
                ValueFlowFact::Copy(copy) => {
                    let to = copy.of(model).to.of(model);
                    if let Some(member) = to.member.filter(|_| !is_of_module(to, model)) {
                        members.push((to.name.into(), member.into(), copy.of(model).from));
                    }
                }
                _ => {}
            }
        }
        arguments.sort_by_key(|(line, call, ..): &Argument| (*line, call.index()));
        members.sort_by_key(|(object, member, _): &(Text, Text, _)| (object.index(), member.index()));
        Handed { arguments: arguments.into(), members: members.into() }
    }

    /// The arguments that the facts state for a call.
    // port: src/core/symbol-linker.ts#argumentFacts@51050e4b8498
    fn arguments_of(&self, call: &CallInfo) -> &[Argument] {
        let wanted = (call.line, Text::from(call.name).index());
        let from = self.arguments.partition_point(|(line, name, ..)| (*line, name.index()) < wanted);
        let count = self.arguments[from..].partition_point(|(line, name, ..)| (*line, name.index()) == wanted);
        &self.arguments[from..from + count]
    }

    /// What stands at one argument of a call. None where no fact says so: a spread, a literal, an expression that the plugin
    /// does not follow.
    // port: src/core/symbol-linker.ts#statedArgument@9fd4d62ad284
    fn argument_at(&self, call: &CallInfo, index: i32) -> Option<Id<ValueCell>> {
        self.arguments_of(call).iter().find(|(_, _, at, _)| *at == index).map(|(.., from)| *from)
    }

    /// What is copied into the members of an object: of a literal that is an argument, or of the attributes of a tag
    /// (`<Table report={report} />`).
    // port: src/core/symbol-linker.ts#membersCopied@5b2bc2a17ba5
    fn copied_into(&self, object: Text) -> &[(Text, Text, Id<ValueCell>)] {
        let from = self.members.partition_point(|(name, ..)| name.index() < object.index());
        let count = self.members[from..].partition_point(|(name, ..)| *name == object);
        &self.members[from..from + count]
    }
}

fn is_of_module(cell: &ValueCell, model: &Model) -> bool {
    cell.module(model) == Some(true)
}

/// The name that the cell is, where it is nothing but a name of the function.
fn plain_name(cell: &ValueCell, model: &Model) -> Option<Text> {
    (cell.member.is_none() && !is_of_module(cell, model)).then(|| cell.name.into())
}

/// The last name of a function (`Browser.show`, `self:show` and `Club#show` are `show`).
// port: src/core/symbol-linker.ts#leafOfName@257ab786f260
fn leaf_of_name(name: &str) -> &str {
    name.rfind(['.', ':', '#']).map_or(name, |at| &name[at + 1..])
}

/// The name of the function that a call runs, and how many arguments before the first one are no parameter's: `run.call(this,
/// x)` runs `run` and its first argument is the receiver. `apply` hands its arguments as one list and states none.
// port: src/core/symbol-linker.ts#throughCall@a60b478afdbc
fn through_call(name: &str) -> Option<(&str, i32)> {
    let before = |verb: &str| name.strip_suffix(verb).filter(|before| !before.is_empty());
    if let Some(run) = before(".call") {
        return Some((run, 1));
    }
    before(".apply").is_none().then_some((name, 0))
}

/// Whether the name holds the helper, and for free.
fn free_in(held: &Holding, name: Text) -> Option<bool> {
    held.iter().find(|(known, _)| *known == name).map(|(_, free)| *free)
}

/// Notes that the name holds the helper. Whether that is news.
// port: src/core/symbol-linker.ts#hold@b7d2caf8a985
fn hold(held: &mut Holding, name: Text, free: bool) -> bool {
    match held.iter_mut().find(|(known, _)| *known == name) {
        Some((_, known)) => {
            let is_news = !*known && free;
            *known |= free;
            is_news
        }
        None => {
            held.push((name, free));
            true
        }
    }
}

/// Adds the names that the function holds a value under once these do: a plain copy of one is another.
// port: src/core/symbol-linker.ts#growHolders@2c3105d798c0
fn grow_holders(function: &FunctionInfo, held: &mut Holding, model: &Model) {
    let facts = function.value_flow.map_or(&[][..], |facts| facts.of(model));
    let mut changed = true;
    while changed {
        changed = false;
        for fact in facts {
            let ValueFlowFact::Copy(copy) = fact else { continue };
            let [from, to] = [copy.of(model).from, copy.of(model).to].map(|cell| plain_name(cell.of(model), model));
            if let (Some(from), Some(to)) = (from, to) {
                changed |= free_in(held, from).is_some_and(|free| hold(held, to, free));
            }
        }
    }
}

/// A call of the file, for who asks which calls run a function.
#[derive(Clone, Copy)]
pub(super) struct CallSite {
    function: Id<FunctionInfo>,
    call: Id<CallInfo>,
    skip: i32,
}

impl NestedScopes {
    /// The nodes by the last name of the function.
    fn by_leaf(&self, run: &Run) -> &Groups<u32> {
        self.by_leaf.get_or_init(|| {
            let leaf = |node: &ScopeNode| run.texts.keep(leaf_of_name(run.text(node.function.of(run.model()).name)));
            Groups::new((0..).zip(&self.nodes).map(|(at, node)| (leaf(node), at)).collect())
        })
    }

    /// The calls of the file by the last name of what they run.
    fn calls_by_leaf(&self, run: &Run) -> &Groups<CallSite> {
        self.calls_by_leaf.get_or_init(|| {
            let mut rows = Vec::new();
            for node in &self.nodes {
                for call in node.function.of(run.model()).calls.ids() {
                    if let Some((name, skip)) = through_call(run.text(call.of(run.model()).name)) {
                        rows.push((run.texts.keep(leaf_of_name(name)), CallSite { function: node.function, call, skip }));
                    }
                }
            }
            Groups::new(rows)
        })
    }
}

impl<'m> Cx<'_, 'm> {
    fn handed_of(self, function: Id<FunctionInfo>) -> Rc<Handed> {
        self.caches.scopes.handed.get_or(function, || Rc::new(Handed::of(function.of(self.run.model()), self.run.model())))
    }

    /// What the declarers of a helper hand down. From each function in `from` the search follows the calls of those that hold
    /// the helper. A call with an argument that is a name of the helper hands it to that parameter at no cost, however far,
    /// and the parameter holds it there too. Any other call costs one hop, of `limit`.
    ///
    /// An object that such a name is copied into a member of (`<Table report={report} />`) hands it to the local that a
    /// destructuring parameter takes that member as (`function Table({ report })`). That is as far, but never free: the count
    /// is of hops that nothing states, so such a call is one as any other. What is handed on past the last hop goes only into
    /// the parameters that hold the helper.
    // port: src/core/symbol-linker.ts#handedReach@9ce0dff78501
    pub(crate) fn handed_reach(self, scopes: &NestedScopes, from: &[Id<FunctionInfo>], helper: Text, limit: u32) -> Res<HandedReach> {
        let (run, model) = (self.run, self.run.model());
        // Made first: it keeps the last names (`warm` of `Squad:warm`) that the calls are looked up by.
        let by_leaf = scopes.by_leaf(run);
        let mut found = HandedReach { reached: Vec::new(), holders: NumberTable::default(), other: Cached::default() };
        // A function waits in the bucket of the hops that it was found at. One that is found again with more parameters that hold
        // the helper is gone through again at its own count, in the bucket that is open.
        let mut buckets: Vec<Vec<(Id<FunctionInfo>, u32)>> = vec![Vec::new(); limit as usize + 2];
        for declarer in from {
            found.holders.set(*declarer, Holder { hops: 0, names: vec![(helper, true)] });
            buckets[0].push((*declarer, 0));
        }
        for level in 0..=limit + 1 {
            let mut next = 0;
            while let Some((function, hops)) = buckets[level as usize].get(next).copied() {
                next += 1;
                let holder = found.holders.get_mut(function).expect("a function in a bucket holds something");
                if holder.hops < hops {
                    continue;
                }
                grow_holders(function.of(model), &mut holder.names, model);
                for call in function.of(model).calls.of(model) {
                    let Some((through, skip)) = through_call(run.text(call.name)) else { continue };
                    // No function of the file bears a name that no text is, and nobody asks for another one.
                    let Some(leaf) = run.texts.find(leaf_of_name(through)) else { continue };
                    // Where the plugin read which declaration the name is bound to, only the function that is written there runs.
                    let bound = call.declared_at(model).filter(|_| skip == 0).map(|span| span.of(model));
                    let runs = |node: &&ScopeNode| {
                        let of = node.function.of(model);
                        bound.is_none_or(|span| span_holds(span, of.line, of.column(model).map(Num::get)))
                    };
                    let candidates: Vec<&ScopeNode> = by_leaf.of(leaf).map(|at| &scopes.nodes[at as usize]).filter(runs).collect();
                    let handings = self.handed_by_call((function, call, skip), &found, &candidates)?;
                    let cost = if handings.iter().any(|handing| handing.free) { hops } else { hops + 1 };
                    let within = cost <= limit;
                    if within {
                        add_once(&mut found.reached, leaf);
                    }
                    for node in candidates {
                        let handed = || handings.iter().filter(|handing| handing.to == node.function);
                        if !within && handed().next().is_none() {
                            continue;
                        }
                        let holder = found.holders.get_or_set(node.function, || Holder { hops: u32::MAX, names: Vec::new() });
                        let mut grew = false;
                        for handing in handed() {
                            grew |= hold(&mut holder.names, handing.name, handing.free);
                        }
                        if !grew && holder.hops <= cost {
                            continue;
                        }
                        holder.hops = holder.hops.min(cost).min(limit + 1);
                        buckets[holder.hops.max(level) as usize].push((node.function, holder.hops));
                    }
                }
            }
        }
        Ok(found)
    }

    /// The parameters of these functions that a call of `caller` hands the helper to. The first `skip` arguments are none of a
    /// parameter.
    fn handed_by_call(self, (caller, call, skip): (Id<FunctionInfo>, &CallInfo, i32), found: &HandedReach, candidates: &[&ScopeNode]) -> Res<Vec<Handing>> {
        let (run, model) = (self.run, self.run.model());
        let (facts, mut handings) = (self.handed_of(caller), Vec::new());
        let holds = |name: Text| found.holders.get(caller).and_then(|holder| free_in(&holder.names, name));
        for (.., at, from) in facts.arguments_of(call) {
            let (from, Ok(index)) = (from.of(model), usize::try_from(at - skip)) else { continue };
            if from.member.is_some() {
                continue;
            }
            let free = holds(from.name.into());
            let members = if free.is_none() { facts.copied_into(from.name.into()) } else { &[] };
            if free.is_none() && members.is_empty() {
                continue;
            }
            for node in candidates {
                let Some(formal) = node.function.of(model).params.of(model).get(index) else { continue };
                if formal.variadic(model) == Some(true) {
                    continue;
                }
                let (to, written) = (node.function, run.text(formal.name));
                if let Some(free) = free {
                    if !written.is_empty() && written.chars().all(|c| is_word(c) || c == '$') {
                        handings.push(Handing { to, name: formal.name.into(), free });
                    }
                    continue;
                }
                let is_helper = |cell: Id<ValueCell>| plain_name(cell.of(model), model).is_some_and(|name| holds(name).is_some());
                for (key, name) in self.formal_bindings(written)? {
                    if members.iter().any(|(_, member, from)| *member == key && is_helper(*from)) {
                        handings.push(Handing { to, name, free: false });
                    }
                }
            }
        }
        Ok(handings)
    }

    /// The locals that a destructuring parameter takes the members as (`{ report, onSave: save }`), each behind its member.
    // port: src/core/symbol-linker.ts#formalBindings@19eb846ed7e9
    fn formal_bindings(self, formal: &str) -> Res<Vec<(Text, Text)>> {
        if !formal.starts_with('{') {
            return Ok(Vec::new());
        }
        let texts = &self.run.texts;
        let bound = destructured_props(formal).into_iter().filter_map(|(key, local)| Some((texts.keep(key), texts.keep(local?))));
        Ok(bound.collect())
    }

    /// Whether one of the functions, the caller and those around it, holds the helper: as a name that it is handed under, or
    /// in a parameter of the helper's name where a declarer of the helper reaches that function.
    ///
    /// Where the calls of a function state their arguments, these say what it holds. Else it is reached in two calls, or in
    /// three where a declarer writes the name of the helper as an argument or an attribute. A function that every call hands
    /// another value is handed none of it, and one that no declarer reaches has a value of its own.
    pub(super) fn is_handed_down(self, scopes: &NestedScopes, helper: ScopeNode, name: Text, takers: impl Iterator<Item = Id<FunctionInfo>>) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let mut takers = takers.peekable();
        if takers.peek().is_none() {
            return Ok(false);
        }
        let reach = self.caches.scopes.handed_down.get_or_try(helper.function, || {
            let declarers: Vec<Id<FunctionInfo>> = scopes.holders(&helper).map(|at| scopes.nodes[at as usize].function).collect();
            let hands_on =
                |call: &CallInfo| Text::from(call.name) == name && matches!(call.passed(model), Some(CallInfoPassed::Argument | CallInfoPassed::Attribute));
            let named = declarers.iter().any(|declarer| declarer.of(model).calls.of(model).iter().any(hands_on));
            self.handed_reach(scopes, &declarers, name, if named { HANDS_DOWN_HOPS_NAMED } else { HANDS_DOWN_HOPS }).map(Rc::new)
        })?;
        let leaf_of = |function: Id<FunctionInfo>| run.texts.find(leaf_of_name(run.text(function.of(model).name)));
        Ok(takers.any(|taker| {
            let is_reached = || leaf_of(taker).is_some_and(|leaf| reach.reached.contains(&leaf));
            reach.holds(taker, name) || (is_reached() && !self.handed_other(scopes, &reach, taker, name))
        }))
    }

    /// Whether every call of the function in the file states a plain name that is not the helper's, where the function has a
    /// parameter of the helper's name.
    fn handed_other(self, scopes: &NestedScopes, reach: &HandedReach, function: Id<FunctionInfo>, helper: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        reach.other.get_or(function, || {
            let of = function.of(model);
            let Some(index) = of.params.of(model).iter().position(|param| param.name == helper) else { return false };
            let Some(leaf) = run.texts.find(leaf_of_name(run.text(of.name))) else { return false };
            // Where nothing is stated, or a member, or a cell for one use, the call may hand the helper on. A local that a call
            // or a `bind` made may be the helper in another form, so it does not show another value.
            let states_another = |site: CallSite| {
                let caller = site.function.of(model);
                let Some(given) = self.handed_of(site.function).argument_at(site.call.of(model), index as i32 + site.skip) else { return false };
                let Some(name) = plain_name(given.of(model), model) else { return false };
                let copies = |fact: &ValueFlowFact| match fact {
                    ValueFlowFact::Copy(copy) => {
                        let to = copy.of(model).to.of(model);
                        to.name == name && to.member.is_none()
                    }
                    _ => false,
                };
                !run.texts.get(name).starts_with('<')
                    && name != helper
                    && !reach.holds(site.function, name)
                    && (caller.params.of(model).iter().any(|param| param.name == name)
                        || caller.value_flow.is_some_and(|facts| facts.of(model).iter().any(copies)))
            };
            let mut sites = scopes.calls_by_leaf(run).of(leaf).peekable();
            sites.peek().is_some() && sites.all(states_another)
        })
    }
}
