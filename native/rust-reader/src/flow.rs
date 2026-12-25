//! A function's function-value flow: `value-flow.ts`, rule for rule.

use crate::arena::{Arena, F, K, NONE};
use crate::text::{is_static_name, lower, upper};
use crate::view::{PathName, View};
use reader_core::lookup::LookupMap;
use reader_core::records::{Cell, Fact};

/// Methods whose result is the receiver's value as far as a held function goes.
fn is_transparent(m: &str) -> bool {
    matches!(
        m,
        "clone"
            | "unwrap"
            | "expect"
            | "unwrap_or_default"
            | "as_ref"
            | "as_mut"
            | "as_deref"
            | "as_deref_mut"
            | "borrow"
            | "borrow_mut"
            | "lock"
            | "read"
            | "write"
            | "to_owned"
            | "into"
            | "take"
            | "cloned"
            | "copied"
            | "ok"
    )
}
/// Methods that yield an element of a collection.
fn is_element_getter(m: &str) -> bool {
    matches!(m, "get" | "get_mut" | "first" | "last" | "pop" | "remove" | "pop_front" | "pop_back" | "swap_remove")
}
/// Methods that put their last argument into the collection they are called on.
fn is_element_putter(m: &str) -> bool {
    matches!(m, "push" | "push_back" | "push_front" | "insert")
}
/// Iterator adapters that keep the element.
fn is_iterator(m: &str) -> bool {
    matches!(m, "iter" | "iter_mut" | "into_iter" | "values" | "values_mut" | "drain" | "cloned" | "copied")
}
/// Paths that wrap a value and hand it on.
fn is_wrapper(path: &str) -> bool {
    matches!(path, "Some" | "Ok" | "Box.new" | "Arc.new" | "Rc.new" | "Arc.clone" | "Rc.clone" | "RefCell.new" | "Mutex.new" | "RwLock.new" | "Cell.new")
}

#[derive(Clone)]
enum Src {
    Cell(Cell),
    Seed(String),
    Result(String, u32),
}

/// What a value holds: `srcs` itself, `stores` its members, and whether those are the receiver's fields.
#[derive(Default)]
struct Val {
    srcs: Vec<Src>,
    stores: Vec<(String, Vec<Src>)>,
    of_self: bool,
}

impl Val {
    fn of(srcs: Vec<Src>) -> Self {
        Val { srcs, ..Default::default() }
    }
}

pub struct Flow<'a, 's> {
    a: &'a Arena<'s>,
    function: u32,
    impl_type: Option<String>,
    /// A function taking no `self`.
    associated: bool,
    /// Each name with the places from which it is bound: a declaring statement's end, a parameter's own start.
    bound: LookupMap<&'s str, Vec<u32>>,
    temps: u32,
    pub facts: Vec<Fact>,
    /// What the function stores into a static: module facts, since no local holds it.
    pub module: Vec<Fact>,
}

impl<'a, 's> Flow<'a, 's> {
    pub fn read(a: &'a Arena<'s>, function: u32, body: u32) -> Self {
        let takes_self = a.field(function, F::Parameters).is_some_and(|ps| {
            a.kids(ps).any(|p| {
                a.kind(p) == K::SelfParam
                    || a.field(p, F::Pattern).is_some_and(|q| a.kind(q) == K::SelfValue || a.kid(q, 0).is_some_and(|s| a.kind(s) == K::SelfValue))
            })
        });
        let mut flow = Flow {
            a,
            function,
            impl_type: a.impl_type(function),
            associated: !takes_self,
            bound: LookupMap::new(),
            temps: 0,
            facts: Vec::new(),
            module: Vec::new(),
        };
        flow.collect();
        flow.visit(body);
        if let Some(tail) = flow.tail_of(body) {
            flow.returned(tail, flow.line(tail));
        }
        flow
    }

    fn line(&self, n: u32) -> u32 {
        self.a.lines.line(self.a.start(n))
    }

    // Names the function binds.

    fn collect(&mut self) {
        let a = self.a;
        let mut stack = vec![self.function];
        let mut idents = Vec::new();
        while let Some(n) = stack.pop() {
            if n != self.function && matches!(a.kind(n), K::Function | K::FunctionSignature) {
                continue;
            }
            if let Some(pattern) = a.declared_pattern(n) {
                idents.clear();
                a.pattern_idents(pattern, &mut idents);
                for &(id, shorthand) in &idents {
                    let name = a.text(id);
                    if !shorthand && lower(name) {
                        let start = self.binding_start(id);
                        self.bound.entry(name).or_default().push(start);
                    }
                }
            }
            stack.extend(a.kids(n));
        }
    }

    fn binding_start(&self, ident: u32) -> u32 {
        let a = self.a;
        let (mut from, mut at) = (ident, a.parent(ident));
        while at != NONE {
            match a.kind(at) {
                K::LetDecl => return a.last_token(at),
                K::LetChain => return a.last_token(from),
                // The condition itself is the one operand.
                K::IfExpr | K::WhileExpr if a.field_name(from) == F::Condition => return a.last_token(from),
                K::ForExpr => return a.field(at, F::Body).map_or(0, |b| a.start(b)),
                K::ClosureExpr | K::Function | K::FunctionSignature => return a.start(at),
                _ => {}
            }
            (from, at) = (at, a.parent(at));
        }
        0
    }

    fn is_bound(&self, name: &str, at: u32) -> bool {
        self.bound.get(name).is_some_and(|from| from.iter().any(|&f| f <= at))
    }

    // Expression shapes.

    fn literal_key(&self, n: u32) -> Option<&'s str> {
        if self.a.kind(n) != K::StringLit {
            return None;
        }
        self.a.text(n).strip_prefix('"')?.strip_suffix('"').filter(|key| !key.contains(['"', '\\']))
    }

    fn element_members(prefix: Option<&str>, key: Option<&str>) -> Vec<String> {
        let all = format!("{}[]", prefix.unwrap_or(""));
        match (key, prefix) {
            (None, _) => vec![all],
            (Some(k), None) => vec![k.to_string(), all],
            (Some(k), Some(p)) => vec![format!("{p}[{k}]"), all],
        }
    }

    /// The one name a plain single-segment path is.
    fn single_name(&self, n: u32) -> Option<PathName<'s>> {
        let names = self.a.path_names(n)?;
        (names.len() == 1).then(|| names[0])
    }

    fn args(&self, args: u32) -> Vec<u32> {
        self.a.kids(args).collect()
    }

    /// The base of a place: `self`, or a name the function binds.
    fn base_of(&self, n: u32) -> Option<&'s str> {
        match self.a.view(n) {
            View::Through(inner, _) => self.base_of(inner),
            View::Method(recv, name, _) if is_transparent(self.a.text(name)) => self.base_of(recv),
            View::Path => self.single_name(n).filter(|one| one.name == "self" || self.is_bound(one.name, one.at)).map(|one| one.name),
            _ => None,
        }
    }

    /// The cells an expression names as a place or reads as a value of one.
    fn cells_of(&self, n: u32) -> Vec<Cell> {
        match self.a.view(n) {
            View::Path => match self.single_name(n) {
                Some(one) if one.name != "self" && (self.is_bound(one.name, one.at) || is_static_name(one.name)) => vec![Cell::name(one.name)],
                _ => vec![],
            },
            View::Through(inner, _) => self.cells_of(inner),
            View::Method(recv, name, _) if is_transparent(self.a.text(name)) => self.cells_of(recv),
            View::Field(base, name) => self.base_of(base).map(|b| Cell::member(b, self.a.text(name))).into_iter().collect(),
            View::Index(base, index) => {
                let key = self.literal_key(index);
                let (of, prefix) = match self.a.view(base) {
                    View::Field(inner, name) => (self.base_of(inner), Some(self.a.text(name))),
                    _ => (self.base_of(base).filter(|&b| b != "self"), None),
                };
                of.map_or(vec![], |b| Self::element_members(prefix, key).iter().map(|m| Cell::member(b, m)).collect())
            }
            _ => vec![],
        }
    }

    fn cell_srcs(&self, n: u32) -> Val {
        Val::of(self.cells_of(n).into_iter().map(Src::Cell).collect())
    }

    fn elements_of(cells: impl IntoIterator<Item = Cell>) -> Vec<Src> {
        cells.into_iter().map(|c| Src::Cell(Cell::member(&c.name, &format!("{}[]", c.member.as_deref().unwrap_or(""))))).collect()
    }

    fn wrapper_key(&self, n: u32) -> Option<String> {
        let names = self.a.path_names(n)?;
        Some(names[names.len().saturating_sub(2)..].iter().map(|p| p.name).collect::<Vec<_>>().join("."))
    }

    fn result_of(&self, n: u32) -> Val {
        self.a.call_name(n).map_or_else(Val::default, |named| Val::of(vec![Src::Result(named.name, named.line)]))
    }

    fn value_of(&self, n: u32) -> Val {
        let a = self.a;
        match a.view(n) {
            View::Path => {
                let Some(names) = a.path_names(n) else { return Val::default() };
                let leaf = names[names.len() - 1];
                if upper(leaf.name) || names.len() == 1 && leaf.name == "self" {
                    return Val::default();
                }
                if names.len() == 1 && self.is_bound(leaf.name, leaf.at) {
                    return Val::of(vec![Src::Cell(Cell::name(leaf.name))]);
                }
                let Some(name) = a.value_name(n) else { return Val::default() };
                Val::of(vec![Src::Seed(match (&self.impl_type, name.strip_prefix("Self.")) {
                    (Some(of), Some(member)) => format!("{of}.{member}"),
                    _ => name,
                })])
            }
            View::Through(inner, _) => self.value_of(inner),
            View::Field(..) | View::Index(..) => self.cell_srcs(n),
            View::Method(recv, name, args) => {
                let method = a.text(name);
                if is_transparent(method) {
                    return self.value_of(recv);
                }
                // `CALLBACK.get()` of a `OnceLock`/`Cell`: the value itself; `handlers.get(k)`: an element.
                if method == "get" && a.kid(args, 0).is_none() {
                    return self.cell_srcs(recv);
                }
                if is_element_getter(method) {
                    return Val::of(Self::elements_of(self.cells_of(recv)));
                }
                self.result_of(n)
            }
            View::Call(callee, args) => {
                let args = self.args(args);
                if let Some(key) = self.wrapper_key(callee).filter(|k| is_wrapper(k) && !args.is_empty()) {
                    return self.value_of(args[if key.ends_with("clone") { 0 } else { args.len() - 1 }]);
                }
                self.result_of(n)
            }
            View::Macro => {
                let is_vec = a.field(n, F::Macro).is_some_and(|m| a.token_text(m).rsplit("::").next() == Some("vec"));
                match a.token_tree(n).filter(|_| is_vec).and_then(|g| a.macro_arguments(g)) {
                    Some(parsed) => self.collection_of(parsed),
                    None => Val::default(),
                }
            }
            View::Array => self.collection_of(n),
            View::Struct => self.struct_of(n),
            _ => Val::default(),
        }
    }

    fn collection_of(&self, list: u32) -> Val {
        let srcs: Vec<Src> = self.a.kids(list).flat_map(|e| self.value_of(e).srcs).collect();
        Val { stores: if srcs.is_empty() { vec![] } else { vec![("[]".to_string(), srcs)] }, ..Default::default() }
    }

    fn struct_of(&self, n: u32) -> Val {
        let a = self.a;
        let path = a.field(n, F::Name).map(|name| a.token_text(name)).unwrap_or_default();
        let last = path.split('<').next().unwrap_or("").trim_end_matches(':').rsplit("::").next().unwrap_or("");
        let mut stores = Vec::new();
        for field in a.field(n, F::Body).into_iter().flat_map(|b| a.kids(b)) {
            let (name, value) = match a.kind(field) {
                K::FieldInit => match (a.field(field, F::Field), a.field(field, F::Value)) {
                    (Some(id), Some(v)) if a.kind(id) == K::FieldIdent => (a.text(id), self.value_of(v)),
                    _ => continue,
                },
                K::ShorthandFieldInit => {
                    let Some(id) = a.kid(field, 0) else { continue };
                    let name = a.text(id);
                    // A bare name as a value: a bound local, else a function in scope.
                    let srcs = if name == "self" || upper(name) {
                        vec![]
                    } else if self.is_bound(name, a.start(id)) {
                        vec![Src::Cell(Cell::name(name))]
                    } else {
                        vec![Src::Seed(name.to_string())]
                    };
                    (name, Val::of(srcs))
                }
                _ => continue,
            };
            if !value.srcs.is_empty() {
                stores.push((format!(".{name}"), value.srcs));
            }
            // A collection field written in place (`handlers: vec![f]`): its elements are the field's.
            stores.extend(value.stores.into_iter().map(|(member, srcs)| (format!(".{name}{member}"), srcs)));
        }
        // Only an associated function builds the instance whose fields are the receiver's.
        let of_self = self.associated && (last == "Self" || self.impl_type.as_deref() == Some(last));
        Val { srcs: vec![], stores, of_self }
    }

    // Facts.

    fn is_module_static(&self, c: &Cell) -> bool {
        is_static_name(&c.name) && !self.bound.contains_key(c.name.as_str())
    }

    fn bind_src(&mut self, to: &Cell, src: Src, line: u32) {
        if to.member.is_none() && self.is_module_static(to) {
            // A static: stated at module scope, where only a function named or another static can be a value.
            match src {
                Src::Seed(f) => self.module.push(Fact::Seed(to.clone(), f, line)),
                Src::Cell(from) if self.is_module_static(&from) => self.module.push(Fact::Copy(from, to.clone(), line)),
                _ => {}
            }
            return;
        }
        self.facts.push(match src {
            Src::Cell(from) => Fact::Copy(from, to.clone(), line),
            Src::Seed(f) => Fact::Seed(to.clone(), f, line),
            Src::Result(call, at) => Fact::Result(call, at, to.clone()),
        });
    }

    fn store_cell(to: &Cell, member: &str) -> Cell {
        match &to.member {
            None => Cell::member(&to.name, member.strip_prefix('.').unwrap_or(member)),
            Some(m) => Cell::member(&to.name, &format!("{m}{member}")),
        }
    }

    fn bind_val(&mut self, to: &Cell, v: &Val, line: u32) {
        let holder = if v.of_self { Cell::name("self") } else { to.clone() };
        if !v.of_self {
            for s in &v.srcs {
                self.bind_src(to, s.clone(), line);
            }
        }
        for (member, srcs) in &v.stores {
            for s in srcs {
                self.bind_src(&Self::store_cell(&holder, member), s.clone(), line);
            }
        }
        // A name that holds members only is still bound here.
        if !v.of_self && !v.stores.is_empty() && to.member.is_none() {
            self.facts.push(Fact::Copy(to.clone(), to.clone(), line));
        }
    }

    fn cell_for(&mut self, mut srcs: Vec<Src>, line: u32, column: u32) -> Option<Cell> {
        match (srcs.len(), srcs.pop()?) {
            (1, Src::Cell(c)) => Some(c),
            (_, last) => {
                srcs.push(last);
                let tmp = Cell::name(&format!("$v{line}_{column}_{}", self.temps));
                self.temps += 1;
                for s in srcs {
                    self.bind_src(&tmp, s, line);
                }
                Some(tmp)
            }
        }
    }

    /// What a pattern binds from a value: a name, a tuple's names pairwise, `Some(x)` the wrapped value.
    fn bind_pattern(&mut self, pattern: u32, value: Option<u32>, v: &Val, line: u32) {
        let a = self.a;
        let Some(at) = a.plain_pattern(pattern) else { return };
        if let Some(id) = a.ident_pattern(at) {
            if lower(a.text(id)) {
                self.bind_val(&Cell::name(a.text(id)), v, line);
            }
        } else if a.kind(at) == K::ReferencePattern {
            if let Some(inner) = a.kid(at, 0) {
                self.bind_pattern(inner, value, v, line);
            }
        } else if let Some(inner) = a.wrapped_pattern(at) {
            self.bind_pattern(inner, value, v, line);
        } else if let (Some(places), Some(value)) = (a.tuple_places(at), value) {
            if a.view(value) == View::Tuple {
                let elems = self.args(value);
                if elems.len() == places.len() {
                    for (p, e) in places.into_iter().zip(elems) {
                        let each = self.value_of(e);
                        self.bind_pattern(p, Some(e), &each, line);
                    }
                }
            }
        }
    }

    fn iterable(&self, n: u32) -> Val {
        match self.a.view(n) {
            View::Through(inner, _) => self.iterable(inner),
            View::Method(recv, name, _) if is_iterator(self.a.text(name)) => self.iterable(recv),
            _ => self.value_of(n),
        }
    }

    fn call_facts(&mut self, n: u32) {
        let a = self.a;
        let (method, callee, args) = match a.view(n) {
            View::Method(recv, name, args) => (Some((recv, a.text(name))), None, self.args(args)),
            View::Call(callee, args) => (None, Some(callee), self.args(args)),
            _ => return,
        };
        let line = self.line(n);
        let named = a.call_name(n);
        if let Some((recv, name)) = method {
            if is_element_putter(name) && !args.is_empty() {
                // `hooks.push(f)`, `map.insert("k", f)`: the last argument becomes an element.
                let value = self.value_of(args[args.len() - 1]).srcs;
                let key = if name == "insert" && args.len() == 2 { self.literal_key(args[0]) } else { None };
                if !value.is_empty() {
                    for cell in self.cells_of(recv) {
                        if cell.member.as_ref().is_some_and(|m| m.ends_with(']')) {
                            continue;
                        }
                        for member in Self::element_members(cell.member.as_deref(), key) {
                            for s in &value {
                                self.bind_src(&Cell::member(&cell.name, &member), s.clone(), line);
                            }
                        }
                    }
                }
            }
            // Methods that store their one argument as the value of the cell they are called on.
            if matches!(name, "set" | "replace") && args.len() == 1 {
                let value = self.value_of(args[0]).srcs;
                if !value.is_empty() {
                    for cell in self.cells_of(recv) {
                        for s in &value {
                            self.bind_src(&cell, s.clone(), line);
                        }
                    }
                }
            }
        }
        if let Some(named) = named.filter(|_| !callee.is_some_and(|c| self.wrapper_key(c).is_some_and(|k| is_wrapper(&k)))) {
            for (index, &arg) in args.iter().enumerate() {
                let srcs = self.value_of(arg).srcs;
                if srcs.is_empty() {
                    continue;
                }
                let (line, column) = a.lines.at(a.start(arg));
                if let Some(cell) = self.cell_for(srcs, line, column) {
                    self.facts.push(Fact::Arg(named.name.clone(), named.line, index, cell));
                }
            }
        }
        // What the callee holds runs: a name the function binds, or a field, element or wrapped value.
        let Some(callee) = callee else { return };
        match a.view(callee) {
            View::Path => {
                if let Some(one) = self.single_name(callee).filter(|one| one.name != "self" && self.is_bound(one.name, one.at)) {
                    self.facts.push(Fact::Invoke(Cell::name(one.name), one.name.to_string(), a.lines.line(one.at)));
                }
            }
            View::Closure | View::Other => {}
            _ => {
                let srcs: Vec<Src> = self.value_of(callee).srcs.into_iter().filter(|s| matches!(s, Src::Cell(_))).collect();
                let (line, column) = a.lines.at(a.start(callee));
                if let Some(cell) = self.cell_for(srcs, line, column) {
                    let call = cell.member.as_ref().map_or_else(|| cell.name.clone(), |m| format!("{}.{m}", cell.name));
                    self.facts.push(Fact::Invoke(cell, call, line));
                }
            }
        }
    }

    /// The value a function body ends in: its last expression when no `;` ends it and no block ended a statement before it.
    fn tail_of(&self, body: u32) -> Option<u32> {
        let a = self.a;
        let mut last = None;
        for n in a.kids(body) {
            let inner = if a.kind(n) == K::ExprStatement { a.kid(n, 0).unwrap_or(n) } else { n };
            let statement_macro = a.kind(inner) == K::MacroInvocation && crate::macros::is_statement_macro(a, inner);
            if !statement_macro && a.starts_with_block(n) {
                return None;
            }
            last = (!statement_macro && a.is_expr(n)).then_some(n);
        }
        last
    }

    /// A returned value: its function values, and the fields a literal of the impl's own type states.
    fn returned(&mut self, n: u32, line: u32) {
        let v = self.value_of(n);
        if v.of_self {
            self.bind_val(&Cell::name("self"), &v, line);
        }
        let column = self.a.lines.at(self.a.start(n)).1;
        if let Some(cell) = self.cell_for(v.srcs, line, column) {
            self.facts.push(Fact::Return(cell, line));
        }
    }

    fn visit(&mut self, body: u32) {
        let a = self.a;
        let mut stack = vec![(body, false)];
        let mut kids = Vec::new();
        while let Some((n, in_closure)) = stack.pop() {
            match a.kind(n) {
                K::Function | K::FunctionSignature => continue,
                K::LetDecl => {
                    if let (Some(pattern), Some(init)) = (a.field(n, F::Pattern), a.field(n, F::Value)) {
                        let v = self.value_of(init);
                        self.bind_pattern(pattern, Some(init), &v, self.line(n));
                    }
                }
                K::LetCondition => {
                    if let (Some(pattern), Some(value)) = (a.field(n, F::Pattern), a.field(n, F::Value)) {
                        let v = self.value_of(value);
                        self.bind_pattern(pattern, Some(value), &v, self.line(n));
                    }
                }
                K::ForExpr => self.loop_facts(n),
                K::AssignExpr => {
                    if let View::Assign(lhs, rhs) = a.view(n) {
                        let v = self.value_of(rhs);
                        for cell in self.cells_of(lhs) {
                            self.bind_val(&cell, &v, self.line(n));
                        }
                    }
                }
                K::ReturnExpr if !in_closure => {
                    if let View::Return(Some(value)) = a.view(n) {
                        self.returned(value, self.line(n));
                    }
                }
                K::CallExpr => self.call_facts(n),
                _ => {}
            }
            let in_closure = in_closure || a.kind(n) == K::ClosureExpr;
            kids.clear();
            kids.extend(a.kids(n));
            stack.extend(kids.iter().rev().map(|&k| (k, in_closure)));
        }
    }

    /// `for h in &self.handlers`: the variable holds each element.
    fn loop_facts(&mut self, n: u32) {
        let (Some(pattern), Some(over)) = (self.a.field(n, F::Pattern), self.a.field(n, F::Value)) else { return };
        let line = self.line(n);
        let over = self.iterable(over);
        let mut elements = Self::elements_of(over.srcs.iter().filter_map(|s| if let Src::Cell(c) = s { Some(c.clone()) } else { None }));
        if !over.stores.is_empty() {
            let tmp = Cell::name(&format!("$v{line}_{}", self.temps));
            self.temps += 1;
            self.bind_val(&tmp, &over, line);
            elements.push(Src::Cell(Cell::member(&tmp.name, "[]")));
        }
        if !elements.is_empty() {
            self.bind_pattern(pattern, None, &Val::of(elements), line);
        }
    }
}
