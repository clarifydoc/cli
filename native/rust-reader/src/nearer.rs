//! What the binding nearest to a call states of its receiver, where a function binds the name more than once:
//! `nearer-binding.ts` over `../shared/nearer-binder.ts`, rule for rule.

use crate::arena::{Arena, F, K, NONE};
use crate::text::{blank_strings, initializer_call, initializer_type, is_field_path, is_lower_ident, lower, with_self};
use crate::view::View;
use reader_core::lookup::LookupMap;
use reader_core::names::{Named, Nearer};
use std::cell::RefCell;
use std::rc::Rc;

/// Members whose result is the value they are called on, or what it wraps.
fn keeps(m: &str) -> bool {
    matches!(
        m,
        "clone"
            | "to_owned"
            | "as_ref"
            | "as_mut"
            | "as_deref"
            | "as_deref_mut"
            | "borrow"
            | "borrow_mut"
            | "try_borrow"
            | "try_borrow_mut"
            | "lock"
            | "try_lock"
            | "blocking_lock"
            | "read"
            | "try_read"
            | "write"
            | "try_write"
            | "upgrade"
            | "downgrade"
            | "cloned"
            | "copied"
            | "take"
            | "unwrap"
            | "expect"
            | "unwrap_or_default"
            | "unwrap_or_else"
            | "unwrap_or"
            | "ok"
            | "ok_or"
            | "ok_or_else"
            | "map_err"
            | "context"
            | "with_context"
            | "into_inner"
    )
}
/// …of them the ones that take the value out of an `Option` or a `Result`.
fn takes_out(m: &str) -> bool {
    m == "expect" || m == "unwrap" || m.strip_prefix("unwrap_").is_some_and(|rest| !rest.is_empty())
}
/// Members that hand out what a collection holds under a key, in an `Option`.
fn takes_item(m: &str) -> bool {
    matches!(
        m,
        "get"
            | "get_mut"
            | "first"
            | "last"
            | "first_mut"
            | "last_mut"
            | "pop"
            | "pop_front"
            | "pop_back"
            | "front"
            | "back"
            | "front_mut"
            | "back_mut"
            | "remove"
    )
}
/// Paths that hand on the value they are given: `Some`, `Arc::new`, `std::sync::Arc::clone`, `Weak::upgrade`.
fn wraps(path: &str) -> bool {
    if matches!(path, "Some" | "Ok") {
        return true;
    }
    let rest = path.strip_prefix("std::").unwrap_or(path);
    let rest = ["sync::", "rc::", "boxed::"].iter().find_map(|p| rest.strip_prefix(p)).unwrap_or(rest);
    let made = ["Arc::", "Rc::", "Box::"].iter().find_map(|p| rest.strip_prefix(p));
    rest == "Weak::upgrade" || matches!(made, Some("new" | "clone" | "downgrade"))
}
/// Iterators over what a map holds, its keys left out.
fn iterates_values(m: &str) -> bool {
    matches!(m, "values" | "values_mut" | "into_values" | "into_values_mut")
}
/// `ITERATORS` of `element-types.ts`.
fn is_iterator(m: &str) -> bool {
    matches!(m, "iter" | "iter_mut" | "into_iter" | "drain" | "values" | "values_mut" | "into_values")
}
/// `KEEPING` of `element-types.ts`: adapters that hand out the same items.
fn keeps_items(m: &str) -> bool {
    matches!(
        m,
        "filter"
            | "skip"
            | "take"
            | "rev"
            | "cloned"
            | "copied"
            | "peekable"
            | "skip_while"
            | "take_while"
            | "chain"
            | "step_by"
            | "inspect"
            | "by_ref"
            | "into_iter"
            | "iter"
            | "iter_mut"
    )
}
/// `CLOSURE_METHODS` of `element-types.ts`: members that run a closure over each item.
fn runs_over_items(m: &str) -> bool {
    matches!(
        m,
        "map"
            | "for_each"
            | "filter"
            | "filter_map"
            | "flat_map"
            | "find"
            | "find_map"
            | "position"
            | "any"
            | "all"
            | "take_while"
            | "skip_while"
            | "inspect"
            | "max_by_key"
            | "min_by_key"
            | "partition"
            | "try_for_each"
            | "map_while"
            | "retain"
    )
}
/// …those of options and results too.
fn runs_over(m: &str) -> bool {
    runs_over_items(m) || matches!(m, "and_then" | "is_some_and" | "is_none_or" | "is_ok_and")
}

/// What a source is besides its `from`.
#[derive(Clone, Copy, Default)]
struct Rest {
    element: bool,
    dereferenced: bool,
    awaited: bool,
    member: bool,
}
const ELEMENT: Rest = Rest { element: true, dereferenced: false, awaited: false, member: false };

type Stated<'f> = &'f dyn Fn() -> Nearer;
/// One run of a block's statements: its `let`s by the names they bind, in source order.
type Lets<'s> = Vec<LookupMap<&'s str, Vec<u32>>>;

/// Reads the receivers of one text's calls; how often a function binds each name is counted once.
pub struct Nearest<'a, 's> {
    a: &'a Arena<'s>,
    counted: RefCell<LookupMap<u32, LookupMap<&'s str, u32>>>,
    blocks: RefCell<LookupMap<u32, Rc<Lets<'s>>>>,
    /// `binder` where a source starts with a name: asked anew, a name bound over itself level after level doubles the work with each.
    sources: RefCell<LookupMap<(u32, String), Option<Nearer>>>,
}

impl<'a, 's> Nearest<'a, 's> {
    pub fn new(a: &'a Arena<'s>) -> Self {
        Nearest { a, counted: RefCell::default(), blocks: RefCell::default(), sources: RefCell::default() }
    }

    /// The binding nearest to `site` of the name `call` starts with; `receiver` is its expression, none in a macro's tokens.
    pub fn read(&self, site: u32, call: &Named, receiver: Option<u32>) -> Option<Nearer> {
        if call.cut || call.receiver_type.is_some() {
            return None;
        }
        // `receiverHead`, for a name that starts in lower case: it takes `this` for the instance, whatever binds it.
        let head = call.name[..call.name.find('.')?].trim_end_matches(['?', '!']);
        if head == "this" || !is_lower_ident(head) || receiver.is_some_and(|r| self.head_name(r) != Some(head)) {
            return None;
        }
        if self.count(site, head) > 1 {
            self.binder(site, head)
        } else {
            None
        }
    }

    /// The plain name an expression of members and calls starts with (`club` of `club.squad()?.first`).
    fn head_name(&self, n: u32) -> Option<&'s str> {
        let mut at = n;
        loop {
            at = match self.a.view(at) {
                View::Path => return self.plain_name(at),
                View::Method(recv, ..) => recv,
                View::Field(base, _) | View::Index(base, _) => base,
                View::Through(inner, _) => inner,
                _ => return None,
            }
        }
    }

    fn is_function(&self, n: u32) -> bool {
        matches!(self.a.kind(n), K::Function | K::FunctionSignature)
    }

    /// How often the function around `site` binds `name`, the macro arguments the site stands in with it.
    fn count(&self, site: u32, name: &str) -> u32 {
        let a = self.a;
        let mut count = 0;
        let mut at = site;
        while at != NONE {
            while !self.is_function(at) && a.kind(at) != K::MacroArgs && a.parent(at) != NONE {
                at = a.parent(at);
            }
            let mut counted = self.counted.borrow_mut();
            let names = counted.entry(at).or_insert_with(|| {
                let mut names: LookupMap<&'s str, u32> = LookupMap::new();
                let mut idents = Vec::new();
                let mut stack = vec![at];
                while let Some(n) = stack.pop() {
                    if let Some(pattern) = a.declared_pattern(n) {
                        a.pattern_idents(pattern, &mut idents);
                    }
                    stack.extend(a.kids(n));
                }
                for (id, _) in idents {
                    if lower(a.text(id)) {
                        *names.entry(a.text(id)).or_default() += 1;
                    }
                }
                names
            });
            count += names.get(name).copied().unwrap_or(0);
            at = if a.kind(at) == K::MacroArgs { a.parent(at) } else { NONE };
        }
        count
    }

    /// `nearerBinder`: the nearest binding, where another one of the same function stands further out.
    fn binder(&self, site: u32, name: &str) -> Option<Nearer> {
        let a = self.a;
        let mut nearest = None;
        let mut seen = 0;
        let mut meet = |stated: Option<Nearer>| {
            if let Some(stated) = stated {
                seen += 1;
                nearest.get_or_insert(stated);
            }
            seen
        };
        let (mut from, mut scope) = (site, a.parent(site));
        while scope != NONE {
            if a.kind(scope) == K::Block {
                self.block_bindings(scope, from, name, &mut meet);
            } else {
                meet(self.binding_at(scope, from, name));
            }
            if self.is_function(scope) {
                return if meet(None) > 1 { nearest } else { None };
            }
            (from, scope) = (scope, a.parent(scope));
        }
        None
    }

    /// The `let`s of a block, a new run after every expression: the statements after one are a scope of their own.
    fn lets_of(&self, block: u32) -> Rc<Lets<'s>> {
        let a = self.a;
        self.blocks
            .borrow_mut()
            .entry(block)
            .or_insert_with(|| {
                let mut runs: Lets = vec![LookupMap::new()];
                let mut idents = Vec::new();
                for n in a.kids(block) {
                    let inner = if a.kind(n) == K::ExprStatement { a.kid(n, 0).unwrap_or(n) } else { n };
                    let expression = a.is_expr(inner) || a.is_tail(inner);
                    if expression && !(a.kind(inner) == K::MacroInvocation && crate::macros::is_statement_macro(a, inner)) {
                        runs.push(LookupMap::new());
                        continue;
                    }
                    let Some(pattern) = a.field(n, F::Pattern).filter(|_| a.kind(n) == K::LetDecl) else { continue };
                    idents.clear();
                    a.pattern_idents(pattern, &mut idents);
                    for &(id, _) in &idents {
                        let of = runs.last_mut().unwrap().entry(a.text(id)).or_default();
                        if of.last() != Some(&n) {
                            of.push(n);
                        }
                    }
                }
                Rc::new(runs)
            })
            .clone()
    }

    fn block_bindings(&self, block: u32, from: u32, name: &str, meet: &mut impl FnMut(Option<Nearer>) -> u32) {
        for run in self.lets_of(block).iter().rev() {
            let Some(lets) = run.get(name) else { continue };
            meet(lets.iter().rev().filter(|&&l| self.a.end(l) <= self.a.start(from)).find_map(|&l| self.let_stated(l, name)));
        }
    }

    fn binding_at(&self, scope: u32, from: u32, name: &str) -> Option<Nearer> {
        let a = self.a;
        match a.kind(scope) {
            K::MatchArm => self.arm_stated(scope, name),
            K::LetChain => self.condition_stated(scope, from, name),
            K::IfExpr if a.field_name(from) == F::Consequence => self.condition_stated(a.field(scope, F::Condition)?, NONE, name),
            K::WhileExpr if a.field_name(from) == F::Body => self.condition_stated(a.field(scope, F::Condition)?, NONE, name),
            K::ForExpr if a.field_name(from) == F::Body => {
                let (pattern, over) = (a.field(scope, F::Pattern)?, a.field(scope, F::Value)?);
                if let Some([first, second]) = a.tuple_places(pattern).as_deref() {
                    if let Some(stated) = self.pair_stated((*first, *second), over, name, true) {
                        return Some(stated);
                    }
                }
                self.pattern_stated(pattern, name, &|| self.element_stated(over, true).unwrap_or_default(), &Nearer::default)
            }
            K::ClosureExpr => self.closure_stated(scope, name),
            K::Function | K::FunctionSignature => {
                let parameters = a.field(scope, F::Parameters)?;
                let parameter =
                    a.kids(parameters).filter(|&p| a.kind(p) == K::Parameter).find(|&p| a.field(p, F::Pattern).is_some_and(|q| self.binds(q, name)))?;
                Some(a.field(parameter, F::Type).map_or_else(Nearer::default, |t| self.typed(t)))
            }
            _ => None,
        }
    }

    fn binds(&self, pattern: u32, name: &str) -> bool {
        let mut idents = Vec::new();
        self.a.pattern_idents(pattern, &mut idents);
        idents.iter().any(|&(id, _)| self.a.text(id) == name)
    }

    /// The one name a plain path is (`club`); none for a longer path or another expression.
    fn plain_name(&self, n: u32) -> Option<&'s str> {
        (self.a.view(n) == View::Path && self.a.kind(n) == K::Ident).then(|| self.a.text(n)).filter(|t| is_lower_ident(t))
    }

    /// The value an expression is once its references, `?`, `.await` and keeping members are off, and whether one of
    /// them took it out of an `Option` or a `Result`.
    fn kept(&self, n: u32) -> (u32, bool) {
        let a = self.a;
        let (mut value, mut out) = (n, false);
        loop {
            value = match a.view(value) {
                View::Through(inner, question) => {
                    out |= question;
                    inner
                }
                View::Method(recv, name, _) if keeps(a.text(name)) => {
                    out |= takes_out(a.text(name));
                    recv
                }
                View::Call(callee, args) if a.kids(args).count() == 1 && wraps(&a.token_text(callee)) => a.kid(args, 0).unwrap_or(value),
                _ => return (value, out),
            }
        }
    }

    /// What `pattern` states of `name` matched against a value that is `whole` and, wrapped in `Some` or `Ok`, holds `held`.
    fn pattern_stated(&self, pattern: u32, name: &str, whole: Stated, held: Stated) -> Option<Nearer> {
        let a = self.a;
        if !self.binds(pattern, name) {
            return None;
        }
        let mut at = pattern;
        let mut wrappers = 0;
        loop {
            let Some(inner) = a.plain_pattern(at) else { return Some(Nearer::default()) };
            if a.ident_pattern(inner).is_some() {
                return Some(match wrappers {
                    0 => whole(),
                    1 => held(),
                    _ => Nearer::default(),
                });
            }
            if let Some(item) = a.wrapped_pattern(inner) {
                at = item;
                wrappers += 1;
            } else if let Some(item) = a.kid(inner, 0).filter(|_| a.kind(inner) == K::ReferencePattern) {
                at = item;
            } else {
                return Some(Nearer::default());
            }
        }
    }

    /// A written type, `Self` as the type of the `impl`.
    fn typed(&self, of: u32) -> Nearer {
        let a = self.a;
        let written = a.text(of);
        if !written.contains("Self") {
            return Nearer { type_name: Some(written.to_string()), ..Default::default() };
        }
        let mut function = of;
        while function != NONE && !self.is_function(function) {
            function = a.parent(function);
        }
        let own = if function == NONE { None } else { a.impl_type(function) };
        Nearer { type_name: with_self(written, own.as_deref()), ..Default::default() }
    }

    fn head_binding(&self, at: u32, head: &str) -> Option<Nearer> {
        let key = (at, head.to_string());
        if let Some(known) = self.sources.borrow().get(&key) {
            return known.clone();
        }
        let nearer = self.binder(at, head);
        self.sources.borrow_mut().insert(key, nearer.clone());
        nearer
    }

    /// `from` as a source the linker types. Where a nearer binding holds the name it starts with, what that one states, taken on for the name alone.
    fn sourced(&self, at: u32, from: &str, rest: Rest) -> Nearer {
        let head = &from[..from.bytes().take_while(|b| b.is_ascii_alphanumeric() || *b == b'_').count()];
        if head.is_empty() {
            return Nearer::default();
        }
        let nearer = if head == "self" { None } else { self.head_binding(at, head) };
        let Some(nearer) = nearer else {
            return Nearer {
                from: Some(from.to_string()),
                element: rest.element,
                dereferenced: rest.dereferenced,
                awaited: rest.awaited,
                member: rest.member,
                ..Default::default()
            };
        };
        if from != head || nearer.type_name.is_none() && nearer.from.is_none() {
            return Nearer::default();
        }
        if !rest.element && !rest.awaited {
            return nearer;
        }
        if nearer.element || nearer.awaited || nearer.member {
            return Nearer::default();
        }
        Nearer { element: rest.element, dereferenced: rest.dereferenced || nearer.dereferenced, awaited: rest.awaited, member: rest.member, ..nearer }
    }

    /// A name, a field path or a call as a source; nothing for any other value.
    fn source_of(&self, value: u32, rest: Rest) -> Nearer {
        let a = self.a;
        if let Some(name) = self.plain_name(value) {
            return self.sourced(value, name, rest);
        }
        if let View::Field(..) = a.view(value) {
            let text = a.token_text(value);
            if is_field_path(&text) {
                return self.sourced(value, &text, Rest { member: !rest.element, ..rest });
            }
        }
        initializer_call(&blank_strings(a.text(value))).map_or_else(Nearer::default, |from| self.sourced(value, &from, rest))
    }

    /// One item of the collection `held` is, or the ordinary result of a method of that name: a name or a field path only.
    fn item_stated(&self, held: u32, method: &str, awaited: bool) -> Nearer {
        let (value, _) = self.kept(held);
        let text = self.a.token_text(value);
        if !is_field_path(&text) {
            return Nearer::default();
        }
        self.sourced(value, &format!("{text}.{method}()"), Rest { element: true, dereferenced: true, awaited, member: false })
    }

    /// What a value states, or with `out` what the `Option` or `Result` it is holds.
    fn value_stated(&self, n: u32, out: bool) -> Nearer {
        let a = self.a;
        let (value, taken) = self.kept(n);
        if let Some(made) = initializer_type(&blank_strings(a.text(value))) {
            return Nearer { type_name: Some(made.to_string()).filter(|m| m != "Self"), ..Default::default() };
        }
        match a.view(value) {
            View::Index(base, _) => return self.item_stated(base, "get", false),
            View::Method(recv, name, _) if takes_item(a.text(name)) => {
                let item = self.item_stated(recv, a.text(name), out || taken);
                if item.from.is_some() {
                    return item;
                }
            }
            _ => {}
        }
        self.source_of(value, Rest { awaited: out || taken, ..Default::default() })
    }

    /// The element of what an iterator chain runs over; none where nothing in it iterates.
    fn element_stated(&self, n: u32, looped: bool) -> Option<Nearer> {
        let a = self.a;
        let (mut at, mut iterates, mut values) = (self.kept(n).0, looped, false);
        while let View::Method(recv, name, _) = a.view(at) {
            let name = a.text(name);
            if !is_iterator(name) && !keeps_items(name) {
                break;
            }
            iterates |= is_iterator(name);
            values |= iterates_values(name);
            at = self.kept(recv).0;
        }
        iterates.then(|| if values { self.item_stated(at, "values", false) } else { self.source_of(at, ELEMENT) })
    }

    /// What a pair states of `name` where a loop or a closure takes each item as one: the numbered element of `enumerate()`, else a map's value.
    fn pair_stated(&self, pair: (u32, u32), n: u32, name: &str, looped: bool) -> Option<Nearer> {
        let a = self.a;
        if let View::Method(recv, method, _) = a.view(n) {
            if a.text(method) == "enumerate" {
                return self.pattern_stated(pair.1, name, &|| self.element_stated(recv, looped).unwrap_or_default(), &Nearer::default);
            }
        }
        let mut at = self.kept(n).0;
        while let View::Method(recv, method, _) = a.view(at) {
            if a.text(method) != "drain" && !keeps_items(a.text(method)) {
                break;
            }
            at = self.kept(recv).0;
        }
        self.pattern_stated(pair.1, name, &|| self.item_stated(at, "values", false), &Nearer::default)
    }

    /// Whether a binding of `name` to `n` keeps the value the name had.
    fn keeps_name(&self, n: u32, name: &str) -> bool {
        self.plain_name(self.kept(n).0) == Some(name)
    }

    fn let_stated(&self, statement: u32, name: &str) -> Option<Nearer> {
        let a = self.a;
        let pattern = a.field(statement, F::Pattern)?;
        match (a.field(statement, F::Type), a.field(statement, F::Value)) {
            (None, Some(value)) => self.match_stated(pattern, value, name),
            (of, _) => self.pattern_stated(pattern, name, &|| of.map_or_else(Nearer::default, |t| self.typed(t)), &Nearer::default),
        }
    }

    /// What `pattern` binds `name` to matched against `value`, a tuple's place by place; none where it keeps the value of the name, or binds no such name.
    fn match_stated(&self, pattern: u32, value: u32, name: &str) -> Option<Nearer> {
        let a = self.a;
        if self.keeps_name(value, name) {
            return None;
        }
        if a.view(value) == View::Tuple {
            let places = a.plain_pattern(pattern).and_then(|p| a.tuple_places(p)).unwrap_or_default();
            let elems: Vec<u32> = a.kids(value).collect();
            if places.len() == elems.len() && !places.iter().any(|&p| a.kind(p) == K::RestPattern) {
                let at = places.iter().position(|&p| self.binds(p, name))?;
                return self.match_stated(places[at], elems[at], name);
            }
        }
        self.pattern_stated(pattern, name, &|| self.value_stated(value, false), &|| self.value_stated(value, true))
    }

    /// What the operands of a condition before `from` bind `name` to, the last of them.
    fn condition_stated(&self, condition: u32, from: u32, name: &str) -> Option<Nearer> {
        let a = self.a;
        let operands: Vec<u32> = if a.kind(condition) == K::LetChain { a.kids(condition).take_while(|&o| o != from).collect() } else { vec![condition] };
        let mut lets = operands.iter().rev().filter(|&&o| a.kind(o) == K::LetCondition);
        lets.find_map(|&o| self.match_stated(a.field(o, F::Pattern)?, a.field(o, F::Value)?, name))
    }

    fn arm_stated(&self, arm: u32, name: &str) -> Option<Nearer> {
        let a = self.a;
        let value = a.field(a.parent(a.parent(arm)), F::Value)?;
        self.match_stated(a.field(arm, F::Pattern)?, value, name)
    }

    /// The call a closure is written as an argument of, through the `Box::new` around it, and which argument it is.
    fn handed_to(&self, closure: u32) -> Option<(u32, usize)> {
        let a = self.a;
        let (mut given, mut at) = (closure, a.parent(closure));
        while at != NONE && !matches!(a.kind(at), K::ClosureExpr | K::Block | K::MacroArgs) {
            if a.is_expr(at) {
                let (callee, args) = match a.view(at) {
                    View::Method(_, _, args) => (None, args),
                    View::Call(callee, args) => (Some(callee), args),
                    _ => return None,
                };
                let arg = a.kids(args).position(|k| k == given)?;
                if !callee.is_some_and(|c| wraps(&a.token_text(c))) {
                    return Some((at, arg));
                }
                given = at;
            }
            at = a.parent(at);
        }
        None
    }

    /// What a parameter of `closure` states: its written type, or what the member it is handed to runs it over.
    fn closure_stated(&self, closure: u32, name: &str) -> Option<Nearer> {
        let a = self.a;
        let parameters: Vec<u32> = a.kids(a.field(closure, F::Parameters)?).collect();
        let pattern_of = |p: u32| if a.kind(p) == K::Parameter { a.field(p, F::Pattern).unwrap_or(p) } else { p };
        let index = parameters.iter().position(|&p| self.binds(pattern_of(p), name))?;
        let pattern = pattern_of(parameters[index]);
        if let Some(of) = a.field(parameters[index], F::Type).filter(|_| a.kind(parameters[index]) == K::Parameter) {
            return self.pattern_stated(pattern, name, &|| self.typed(of), &Nearer::default);
        }
        let handed = self.handed_to(closure);
        let over = handed.and_then(|(call, arg)| match a.view(call) {
            View::Method(recv, method, _) => {
                let method = a.text(method);
                (parameters.len() == 1 && (runs_over(method) || arg == 1 && matches!(method, "map_or" | "map_or_else"))).then_some((recv, method))
            }
            _ => None,
        });
        let Some((recv, method)) = over else {
            let Some((callee, arg)) = handed.and_then(|(call, arg)| Some((a.call_name(call)?, arg))) else { return Some(Nearer::default()) };
            let parameter = |awaited: bool| Nearer { from: Some(callee.name.clone()), handed: Some((callee.line, arg, index)), awaited, ..Default::default() };
            return self.pattern_stated(pattern, name, &|| parameter(false), &|| parameter(true));
        };
        if let Some(places) = a.tuple_places(pattern) {
            let stated = match places[..] {
                [first, second] if runs_over_items(method) => self.pair_stated((first, second), recv, name, false),
                _ => None,
            };
            return Some(stated.unwrap_or_default());
        }
        // `clubs.iter().map(|club| …)` hands an element, `maybe.map(|club| …)` what the `Option` or `Result` holds.
        if self.keeps_name(recv, name) {
            return None;
        }
        self.pattern_stated(pattern, name, &|| self.element_stated(recv, method == "retain").unwrap_or_else(|| self.value_stated(recv, true)), &Nearer::default)
    }
}
