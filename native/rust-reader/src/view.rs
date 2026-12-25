//! What an expression is and what a call of it is named: `expression-view.ts` and the naming half of `antlr.ts`.

use crate::arena::{Arena, F, K};
use crate::text::{is_library_root, lower, qualified_self, unraw, upper};
use reader_core::names::Named;

/// How many calls deep a chain is named: `CHAIN_DEPTH` of `antlr.ts`.
const CHAIN_DEPTH: usize = 8;

/// An expression by its shape.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum View {
    Path,
    Closure,
    Struct,
    Macro,
    /// `recv.name(…)`: the receiver, the name and the argument list.
    Method(u32, u32, u32),
    /// `base.name`
    Field(u32, u32),
    /// `callee(…)`: the callee and the argument list.
    Call(u32, u32),
    /// `base[index]`
    Index(u32, u32),
    /// A reference, `*`, `?`, `.await`, `as` or parentheses around a value; true for a `?`.
    Through(u32, bool),
    Assign(u32, u32),
    Return(Option<u32>),
    Array,
    Tuple,
    Other,
}

/// A name in the source and where it starts.
#[derive(Clone, Copy)]
pub struct PathName<'s> {
    pub name: &'s str,
    pub at: u32,
}

impl<'s> Arena<'s> {
    /// An expression; the steps after a block that ends a statement (`Arena::is_tail`) are none.
    pub fn is_expr(&self, n: u32) -> bool {
        use K::*;
        !self.is_tail(n)
            && matches!(
                self.kind(n),
                ArrayExpr
                    | AssignExpr
                    | AsyncBlock
                    | AwaitExpr
                    | BinaryExpr
                    | Block
                    | BoolLit
                    | BreakExpr
                    | CallExpr
                    | CharLit
                    | ClosureExpr
                    | CompoundAssignExpr
                    | ConstBlock
                    | ContinueExpr
                    | Crate
                    | FieldExpr
                    | FloatLit
                    | ForExpr
                    | GenBlock
                    | GenericFunction
                    | Ident
                    | IfExpr
                    | IndexExpr
                    | IntLit
                    | LoopExpr
                    | MacroInvocation
                    | MatchExpr
                    | Metavariable
                    | ParenExpr
                    | RangeExpr
                    | RawStringLit
                    | ReferenceExpr
                    | ReturnExpr
                    | ScopedIdent
                    | SelfValue
                    | StringLit
                    | StructExpr
                    | Super
                    | TryBlock
                    | TryExpr
                    | TupleExpr
                    | TypeCastExpr
                    | UnaryExpr
                    | UnitExpr
                    | UnsafeBlock
                    | WhileExpr
                    | YieldExpr
            )
    }

    pub fn view(&self, n: u32) -> View {
        if self.is_tail(n) {
            return View::Other;
        }
        let through = |inner: Option<u32>, question: bool| inner.map_or(View::Other, |i| View::Through(i, question));
        match self.kind(n) {
            K::Ident | K::SelfValue | K::Crate | K::Super | K::Metavariable | K::ScopedIdent | K::GenericFunction => View::Path,
            K::ClosureExpr => View::Closure,
            K::StructExpr => View::Struct,
            K::MacroInvocation => View::Macro,
            K::CallExpr => {
                let (Some(callee), Some(args)) = (self.kid(n, 0), self.field(n, F::Arguments)) else { return View::Other };
                let member = if self.kind(callee) == K::GenericFunction { self.kid(callee, 0).unwrap_or(callee) } else { callee };
                match self.member(member) {
                    Some((recv, name)) => View::Method(recv, name, args),
                    None => View::Call(callee, args),
                }
            }
            K::FieldExpr => self.member(n).map_or(View::Other, |(base, name)| View::Field(base, name)),
            K::IndexExpr => match (self.kid(n, 0), self.kid(n, 1)) {
                (Some(base), Some(index)) => View::Index(base, index),
                _ => View::Other,
            },
            K::TryExpr => through(self.kid(n, 0), true),
            K::AwaitExpr | K::ParenExpr | K::TypeCastExpr => through(self.kid(n, 0), false),
            K::ReferenceExpr => through(self.field(n, F::Value), false),
            K::UnaryExpr if self.text(n).starts_with('*') => through(self.kid(n, 0), false),
            K::AssignExpr => match (self.field(n, F::Left), self.field(n, F::Right)) {
                (Some(lhs), Some(rhs)) => View::Assign(lhs, rhs),
                _ => View::Other,
            },
            K::ReturnExpr => View::Return(self.kid(n, 0)),
            K::ArrayExpr if self.field(n, F::Length).is_none() => View::Array,
            K::TupleExpr => View::Tuple,
            _ => View::Other,
        }
    }

    /// `base.name` of a field expression, none for a tuple's `base.0`.
    fn member(&self, n: u32) -> Option<(u32, u32)> {
        if self.kind(n) != K::FieldExpr {
            return None;
        }
        let name = self.field(n, F::Field).filter(|&f| self.kind(f) == K::FieldIdent)?;
        Some((self.kid(n, 0)?, name))
    }

    fn name(&self, n: u32) -> PathName<'s> {
        PathName { name: self.text(n), at: self.start(n) }
    }

    /// The names of a plain path (`a::b::c`, `Self::x`), or none when it is something else.
    pub fn path_names(&self, n: u32) -> Option<Vec<PathName<'s>>> {
        let mut names = Vec::new();
        let mut at = n;
        if self.is_tail(n) {
            return None;
        }
        loop {
            match self.kind(at) {
                K::Ident | K::SelfValue | K::Crate | K::Super | K::Metavariable | K::TypeIdent => {
                    names.push(self.name(at));
                    break;
                }
                K::GenericFunction if at == n => at = self.kid(at, 0)?,
                K::GenericType | K::GenericTurbofish => at = self.field(at, F::Type)?,
                K::ScopedIdent | K::ScopedTypeIdent => {
                    names.push(self.name(self.field(at, F::Name)?));
                    match self.field(at, F::Path) {
                        Some(path) => at = path,
                        None => break,
                    }
                }
                _ => return None,
            }
        }
        names.reverse();
        Some(names)
    }

    fn named(&self, name: &str, leaf: &str, at: u32) -> Named {
        let (line, col) = self.lines.at(at);
        Named { name: unraw(name), leaf: unraw(leaf), line, col, ..Default::default() }
    }

    /// The call an expression is, as the function's calls name it; none for any other expression.
    pub fn call_name(&self, n: u32) -> Option<Named> {
        match self.view(n) {
            View::Call(callee, _) => self.path_call(callee),
            View::Method(recv, name, _) => self.method_call(recv, name),
            _ => None,
        }
    }

    /// `<Club as Ranked>::rank`: the trait's (or the type's) member; a function of an associated type
    /// (`<Val as Export>::Untrusted::import`) is nothing a name spells.
    fn qualified_call(&self, callee: u32) -> Option<Named> {
        let path = if self.kind(callee) == K::GenericFunction { self.kid(callee, 0)? } else { callee };
        if self.kind(path) != K::ScopedIdent || self.is_tail(callee) {
            return None;
        }
        let bracketed = self.field(path, F::Path).filter(|&p| self.kind(p) == K::BracketedType)?;
        let last = self.name(self.field(path, F::Name)?);
        let inner = self.kid(bracketed, 0)?;
        let target = if self.kind(inner) == K::QualifiedType {
            qualified_self(&self.token_text(self.field(inner, F::Type)?), Some(&self.token_text(self.field(inner, F::Alias)?)), last.name)
        } else {
            qualified_self(&self.token_text(inner), None, last.name)
        }?;
        let mut named = self.named(&target.name, last.name, last.at);
        named.receiver_type = target.receiver_type;
        named.keep_noise = target.keep_noise;
        named.fallback_trait = target.fallback_trait;
        (named.fallback, named.fallback_receiver_type) = target.fallback.unzip();
        Some(named)
    }

    /// A call of a path: `f(`, `Club::new(` (on the type `Club`), `Self::check(`, `db::query(` (as written).
    pub fn path_call(&self, callee: u32) -> Option<Named> {
        let Some(names) = self.path_names(callee) else { return self.qualified_call(callee) };
        let leaf = *names.last()?;
        if names.len() == 1 {
            return Some(self.named(leaf.name, leaf.name, leaf.at));
        }
        let joined = |of: &[PathName]| of.iter().map(|n| n.name).collect::<Vec<_>>().join("::");
        let (first, owner) = (names[0], names[names.len() - 2]);
        if upper(owner.name) {
            // A trait or type of the standard library binds no project type of that name.
            if is_library_root(first.name) && names.len() > 2 && lower(names[1].name) {
                return Some(Named { keep_noise: true, ..self.named(&joined(&names), leaf.name, first.at) });
            }
            // The module path written before the type is what binds the type.
            return Some(Named {
                receiver_type: Some(joined(&names[..names.len() - 1])),
                ..self.named(&format!("{}.{}", owner.name, leaf.name), leaf.name, owner.at)
            });
        }
        // `self::helper(` is the module's own function; so is a type built through a path (`core::NodeId(1)`).
        if names.len() == 2 && owner.name == "self" || upper(leaf.name) {
            return Some(self.named(leaf.name, leaf.name, leaf.at));
        }
        Some(Named { keep_noise: !is_library_root(first.name), ..self.named(&joined(&names), leaf.name, first.at) })
    }

    /// `Html(body)`: a call of a capitalized name builds a value of that tuple struct, so its methods are the type's.
    fn constructed_type(&self, n: u32) -> Option<PathName<'s>> {
        let View::Call(callee, _) = self.view(n) else { return None };
        let names = self.path_names(callee)?;
        (names.len() == 1 && upper(names[0].name)).then(|| names[0])
    }

    /// The chain a call's result is named by (`Club.new`, `Club.new` + `squad`), one part per call, and where it starts.
    fn chain(&self, n: u32) -> Option<(Vec<String>, u32)> {
        match self.view(n) {
            View::Call(callee, _) => {
                let names = self.path_names(callee)?;
                match names[..] {
                    [one] if !upper(one.name) => Some((vec![one.name.to_string()], one.at)),
                    [owner, leaf] if upper(owner.name) => Some((vec![format!("{}.{}", owner.name, leaf.name)], owner.at)),
                    _ => None,
                }
            }
            View::Method(recv, name, _) => {
                let method = unraw(self.text(name));
                if let Some((mut parts, at)) = self.chain(recv) {
                    if parts.len() >= CHAIN_DEPTH {
                        return None;
                    }
                    parts.push(method);
                    return Some((parts, at));
                }
                let head = self.last_name(recv).or_else(|| self.constructed_type(recv))?;
                Some((vec![format!("{}.{method}", head.name)], head.at))
            }
            _ => None,
        }
    }

    pub fn is_literal(&self, n: u32) -> bool {
        matches!(self.kind(n), K::StringLit | K::RawStringLit | K::CharLit | K::IntLit | K::FloatLit | K::BoolLit)
    }

    fn method_call(&self, recv: u32, name: u32) -> Option<Named> {
        let leaf = self.name(name);
        if let Some(prev) = self.last_name(recv) {
            return Some(Named { cut: self.names_longer_path(recv), ..self.named(&format!("{}.{}", prev.name, leaf.name), leaf.name, prev.at) });
        }
        if let Some((parts, at)) = self.chain(recv) {
            let chain = parts.iter().map(|p| format!("{p}()")).collect::<Vec<_>>().join(".");
            return Some(self.named(&format!("{chain}.{}", leaf.name), leaf.name, at));
        }
        let of_type = |of: &str, at: u32| Named { receiver_type: Some(of.to_string()), ..self.named(&format!("{of}.{}", leaf.name), leaf.name, at) };
        if let Some(built) = self.constructed_type(recv) {
            return Some(of_type(built.name, built.at));
        }
        // A struct literal names its type: `ReportQuery { … }.list(pool)` is `ReportQuery.list`.
        if self.view(recv) == View::Struct {
            let path = self.token_text(self.field(recv, F::Name)?);
            return Some(of_type(last_segment(&path), leaf.at));
        }
        // A receiver no name spells but that ends in no call or index: the method alone.
        let bare = !self.is_tail(recv) && (matches!(self.kind(recv), K::TryExpr | K::AwaitExpr) || self.is_literal(recv));
        bare.then(|| self.named(leaf.name, leaf.name, leaf.at))
    }

    /// The receiver is a path of more than one name that does not start at `self`: its call is named by the last two.
    fn names_longer_path(&self, n: u32) -> bool {
        let (mut count, mut at) = (0, n);
        loop {
            if let Some(names) = self.path_names(at) {
                return count + names.len() > 1 && names[0].name != "self";
            }
            if self.kind(at) != K::FieldExpr {
                return false;
            }
            let Some(base) = self.kid(at, 0) else { return false };
            count += 1;
            at = base;
        }
    }

    /// The last name of a name path or field chain (`a::B`, `self.repo`), or none for anything else.
    pub fn last_name(&self, n: u32) -> Option<PathName<'s>> {
        if let Some(names) = self.path_names(n) {
            return names.last().copied();
        }
        let View::Field(base, name) = self.view(n) else { return None };
        self.names_a_place(base).then(|| self.name(name))
    }

    /// A name path, through fields and tuple fields (`self.0.1`).
    fn names_a_place(&self, n: u32) -> bool {
        let mut at = n;
        while !self.is_tail(at) && self.kind(at) == K::FieldExpr {
            let Some(base) = self.kid(at, 0) else { return false };
            at = base;
        }
        self.path_names(at).is_some()
    }

    /// A name as a call of it would be recorded (`Club.save`, `tools::wrench`, `save`).
    pub fn value_name(&self, n: u32) -> Option<String> {
        self.path_call(n).map(|named| named.name)
    }

    /// The names a pattern binds: each name's node, and whether it is a field's shorthand (`Club { coach }`).
    pub fn pattern_idents(&self, pattern: u32, out: &mut Vec<(u32, bool)>) {
        match self.kind(pattern) {
            K::Ident => out.push((pattern, false)),
            K::ShorthandFieldIdent => out.push((pattern, true)),
            K::FieldPattern => match self.field(pattern, F::Pattern) {
                Some(inner) => self.pattern_idents(inner, out),
                None => self.kids(pattern).filter(|&k| self.kind(k) == K::ShorthandFieldIdent).for_each(|k| out.push((k, true))),
            },
            K::TupleStructPattern | K::StructPattern => {
                for k in self.kids(pattern).filter(|&k| self.field_name(k) != F::Type) {
                    self.pattern_idents(k, out);
                }
            }
            K::MatchPattern => {
                if let Some(inner) = self.kid(pattern, 0) {
                    self.pattern_idents(inner, out);
                }
            }
            K::MutPattern | K::RefPattern | K::ReferencePattern | K::TuplePattern | K::SlicePattern | K::OrPattern | K::CapturedPattern => {
                for k in self.kids(pattern) {
                    self.pattern_idents(k, out);
                }
            }
            _ => {}
        }
    }

    /// The pattern `n` declares names with, when it is a node that does.
    pub fn declared_pattern(&self, n: u32) -> Option<u32> {
        match self.kind(n) {
            K::LetDecl | K::LetCondition | K::ForExpr => self.field(n, F::Pattern),
            K::Parameter if self.kind(self.parent(self.parent(n))) != K::FunctionType => self.field(n, F::Pattern),
            K::MatchArm => self.field(n, F::Pattern),
            _ if self.parent(n) != crate::arena::NONE && self.kind(self.parent(n)) == K::ClosureParams && self.kind(n) != K::Parameter => Some(n),
            _ => None,
        }
    }

    /// The pattern under parentheses; none for alternatives.
    pub fn plain_pattern(&self, pattern: u32) -> Option<u32> {
        let mut at = pattern;
        loop {
            match self.kind(at) {
                K::MatchPattern => at = self.kid(at, 0)?,
                K::OrPattern | K::RangePattern => return None,
                K::TuplePattern if self.is_grouped(at) => at = self.kid(at, 0)?,
                _ => return Some(at),
            }
        }
    }

    /// `(p)`, which the grammar reads as a tuple of one; the tuple is `(p,)`.
    fn is_grouped(&self, tuple: u32) -> bool {
        let mut kids = self.kids(tuple);
        let (Some(only), None) = (kids.next(), kids.next()) else { return false };
        self.kind(only) != K::RestPattern && !crate::lexer::lex_at(self, self.end(only), self.end(tuple)).iter().any(|t| t.t == crate::lexer::T::Comma)
    }

    /// The places of a tuple pattern; none for any other pattern and for `()`.
    pub fn tuple_places(&self, pattern: u32) -> Option<Vec<u32>> {
        if self.kind(pattern) != K::TuplePattern || self.is_grouped(pattern) {
            return None;
        }
        Some(self.kids(pattern).collect::<Vec<_>>()).filter(|places| !places.is_empty())
    }

    /// The one name an identifier pattern is (`club`, `mut club`, `ref club`), none when it is bound to a pattern too.
    pub fn ident_pattern(&self, pattern: u32) -> Option<u32> {
        let mut at = pattern;
        while matches!(self.kind(at), K::MutPattern | K::RefPattern) {
            at = self.kid(at, 0)?;
        }
        (self.kind(at) == K::Ident).then_some(at)
    }

    /// What `Some(x)` or `Ok(x)` wraps, whatever the path it is written by.
    pub fn wrapped_pattern(&self, pattern: u32) -> Option<u32> {
        if self.kind(pattern) != K::TupleStructPattern {
            return None;
        }
        let of = self.token_text(self.field(pattern, F::Type)?);
        let leaf = of.rsplit("::").next()?;
        let mut items = self.kids(pattern).filter(|&k| self.field_name(k) != F::Type);
        let (Some(only), None) = (items.next(), items.next()) else { return None };
        matches!(leaf, "Some" | "Ok").then_some(only)
    }

    /// The type of the `impl` around `n` (`Club` of `impl<T> Club<T>` and of `impl Garage for Club`).
    pub fn impl_type(&self, n: u32) -> Option<String> {
        let mut at = self.parent(n);
        while at != crate::arena::NONE && self.kind(at) != K::ImplItem {
            at = self.parent(at);
        }
        if at == crate::arena::NONE {
            return None;
        }
        let mut of = self.field(at, F::Type)?;
        if self.kind(of) == K::ReferenceType {
            of = self.field(of, F::Type)?;
        }
        let text = self.token_text(of);
        let name = text.split('<').next()?.rsplit("::").next()?.to_string();
        // A blanket impl's type is one of its own generic parameters: no type of the project.
        let generic = self.field(at, F::TypeParameters).is_some_and(|p| {
            self.token_text(p).split(['<', ',']).skip(1).any(|part| {
                let end = part.bytes().take_while(|b| b.is_ascii_alphanumeric() || *b == b'_').count();
                part[..end] == name
            })
        });
        (crate::text::is_type_name(&name) && !generic).then_some(name)
    }
}

/// `league::Club::<u8>` → `Club::<u8>`: the last segment of a path with its generic arguments.
fn last_segment(path: &str) -> &str {
    let mut depth = 0;
    let mut from = 0;
    let b = path.as_bytes();
    for i in 0..b.len() {
        match b[i] {
            b'<' => depth += 1,
            b'>' => depth -= 1,
            b':' if depth == 0 && b[i + 1..].first().is_some_and(|&c| c != b':' && c != b'<') => from = i + 1,
            _ => {}
        }
    }
    &path[from..]
}
