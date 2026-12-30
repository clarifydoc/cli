//! The parameters of the functions without a name that a body has: `run := func(g *Garage) { g.Open() }`.

use std::borrow::Cow;

use file_program::Function;
use js_regex::{js_regex, units};
use lookup::LookupSet;
use model::{cut_text, Ordered};

use crate::names::{is_declared_at, member_calls, pair, uses};
use crate::syntax::{closing, entries, without_space};

/// A function without a name that binds a name: where its parameters and its body begin, where it ends, and the type that it
/// writes, where that is one with a name.
struct Span<'t> {
    open: usize,
    from: usize,
    to: usize,
    of: Option<Cow<'t, str>>,
}

/// What the functions of a body bind as parameters.
pub struct Literals<'t> {
    /// The body without comments and with blanked strings.
    text: &'t str,
    /// The line that it begins on.
    line: u32,
    /// Each name that one of them binds.
    names: Ordered<&'t str, bool>,
    /// By the name, an outer one before those in it.
    bound: Ordered<&'t str, Vec<Span<'t>>>,
}

/// The type of a parameter in a function that binds its name.
#[derive(Clone, PartialEq)]
enum Written<'t> {
    As(Cow<'t, str>),
    /// It is written, and is no type with a name.
    Unread,
}

fn bare(of: &str) -> &str {
    of.strip_prefix('*').unwrap_or(of)
}

impl<'t> Literals<'t> {
    /// Reads a body.
    ///
    // port: src/extractors/plugins/go/literal-params.ts#goLiteralParams@85808c3a29cc
    // port: src/extractors/plugins/go/literal-params.ts#BODY_START@9776053fa565
    // port: src/extractors/plugins/go/literal-params.ts#NAMED_TYPE@0e098f727f8a
    #[inline(never)]
    pub fn read(text: &'t str, line: u32) -> Self {
        let mut literals = Literals { text, line, names: Ordered::default(), bound: Ordered::default() };
        for found in js_regex!(r"(?<![\w.])func\s*\(", "g").match_all(text) {
            let open = found.end() - 1;
            let Some(close) = closing(text, open) else { continue };
            if !js_regex!(r"^\s*(?:\([^()]*\)|[\w.*[\]]+)?\s*\{").test(cut_text(&text[close + 1..], 199)) {
                continue;
            }
            let Some(from) = text[close..].find('{').map(|from| close + from) else { continue };
            let to = closing(text, from).unwrap_or(text.len());
            let params = entries(&text[open + 1..close]);
            if !params.iter().any(|param| js_regex!(r"^[A-Za-z_]\w*\s+\S").test(*param)) {
                continue;
            }
            // A name alone has the type that is written behind it.
            let mut of: Option<Cow<'t, str>> = None;
            for param in params.into_iter().rev() {
                let name = if let Some(named) = js_regex!(r"^([A-Za-z_]\w*)\s+(\S[\s\S]*)$").exec(param, 0) {
                    of = named.get(2).map(without_space);
                    named.get(1).unwrap_or_default()
                } else if js_regex!(r"^[A-Za-z_]\w*$").test(param) {
                    param
                } else {
                    continue;
                };
                literals.names.set(name, true);
                if name != "_" {
                    let of = of.clone().filter(|of| js_regex!(r"^\*?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$").test(&**of));
                    literals.bound.push(name, Span { open, from, to, of });
                }
            }
        }
        // A name that the body has outside of them too can be something else there.
        for (name, spans) in literals.bound.rows() {
            if uses(text, name).any(|at| !spans.iter().any(|span| span.open <= at && at <= span.to)) {
                literals.names.set(name, false);
            }
        }
        literals
    }

    /// The names that only they bind.
    pub fn names(&self) -> impl Iterator<Item = &'t str> + '_ {
        self.names.rows().iter().filter(|(_, is_own)| *is_own).map(|(name, _)| *name)
    }

    /// The names whose type is the same wherever they are bound.
    pub fn typed(&self) -> impl Iterator<Item = (&'t str, Cow<'t, str>)> + '_ {
        self.bound.rows().iter().filter(|(name, _)| self.names.get(name) == Some(&true)).filter_map(|(name, spans)| {
            let of = spans[0].of.as_ref()?;
            spans.iter().all(|span| span.of.as_deref().map(bare) == Some(bare(of))).then(|| (*name, of.clone()))
        })
    }

    /// The names that they bind, and whether one of them gives another type to it than `of`.
    pub fn bound(&self) -> impl Iterator<Item = (&'t str, impl Fn(&str) -> bool + '_)> {
        self.bound.rows().iter().map(|(name, spans)| (*name, |of: &str| spans.iter().any(|span| span.of.as_deref().map(bare) != Some(bare(of)))))
    }

    /// Says of each call of a member of a name what the name is where it stands in a function that binds it. A call that is
    /// written in several places is one in the list: one that sees another type is added. Gives the lines of the calls
    /// that have a type now. `raw` has the lines of the body as they are written: a blanked string has another count of
    /// characters.
    ///
    // port: src/extractors/plugins/go/literal-params.ts#typeLiteralParamCalls@71f0630cd6f8
    pub fn type_calls(&self, raw: &[&str], function: &mut Function<'t>, name: &'t str) -> LookupSet<u32> {
        let mut lines = LookupSet::new();
        let is_member = |row: &usize| {
            let call = &function.calls[*row];
            call.receiver_type().is_none() && pair(&call.name).is_some_and(|(head, _)| head == name)
        };
        let rows: Vec<usize> = (0..function.calls.len()).filter(is_member).collect();
        let Some(spans) = self.bound.get(name).filter(|_| !rows.is_empty()) else { return lines };
        let declared: Vec<usize> = uses(self.text, name).filter(|at| is_declared_at(self.text, *at, name)).collect();
        let mut sites: Ordered<&'t str, Vec<Site<'t>>> = Ordered::default();
        let (mut line, mut start) = (self.line, 0);
        for (at, member) in member_calls(self.text, name) {
            line += self.text[start..at].matches('\n').count() as u32;
            start = self.text[..at].rfind('\n').map_or(0, |feed| feed + 1).max(start);
            let inner = spans.iter().rfind(|span| span.from < at && at < span.to);
            let inner = inner.filter(|inner| !declared.iter().any(|declared| inner.from < *declared && *declared < at));
            let of = inner.map(|inner| inner.of.clone().map_or(Written::Unread, Written::As));
            let column = units(&raw[(line - self.line) as usize][..at - start]) as u32;
            sites.push(member, Site { line, column, of });
        }
        for (member, sites) in sites.rows() {
            let own: Vec<usize> = rows.iter().copied().filter(|row| pair(&function.calls[*row].name).is_some_and(|(_, called)| called == *member)).collect();
            if own.is_empty() || sites.iter().all(|site| site.of.is_none()) {
                continue;
            }
            let mut seen: Vec<Option<Written>> = Vec::new();
            for row in &own {
                let call = &mut function.calls[*row];
                let of = sites.iter().find(|site| site.line == call.line).and_then(|site| site.of.clone());
                state(call, of.as_ref());
                seen.push(of);
            }
            for site in sites {
                if !seen.contains(&site.of) {
                    seen.push(site.of.clone());
                    let mut call = function.calls[own[0]].clone();
                    (call.line, call.column) = (site.line, site.column);
                    call.facts_mut().receiver_type = None;
                    call.facts_mut().receiver_untyped = false;
                    state(&mut call, site.of.as_ref());
                    function.calls.push(call);
                }
            }
            let is_typed = |site: &&Site| site.of.is_some() && !sites.iter().any(|other| other.line == site.line && other.of.is_none());
            sites.iter().filter(is_typed).for_each(|site| {
                lines.insert(site.line);
            });
        }
        lines
    }
}

/// A place where a member of a name is called.
struct Site<'t> {
    line: u32,
    column: u32,
    /// The type of the name there. None: no function without a name binds it.
    of: Option<Written<'t>>,
}

fn state<'t>(call: &mut file_program::Call<'t>, of: Option<&Written<'t>>) {
    match of {
        Some(Written::As(of)) => call.facts_mut().receiver_type = Some(of.clone()),
        Some(Written::Unread) => call.facts_mut().receiver_untyped = true,
        None => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_program::Call;

    #[test]
    fn a_function_without_a_name_binds_names() {
        let text =
            "run := func(g, h *Garage, _ int) {}; use(func(c *Car) { c.Go() }); func(c Car) error {}; f(func(i interface{ A() }) {}); f(func(*Bay) {}); h.x()";
        let literals = Literals::read(text, 1);
        assert_eq!(literals.names().collect::<Vec<_>>(), ["_", "g", "c", "i"]);
        assert_eq!(literals.typed().collect::<Vec<_>>(), [("g", "*Garage".into()), ("c", "*Car".into())]);
        let others = |of: &'static str| literals.bound().map(|(name, differs)| (name, differs(of))).collect::<Vec<_>>();
        assert_eq!(others("Car"), [("h", true), ("g", true), ("c", false), ("i", true)]);
    }

    #[test]
    fn a_call_sees_the_nearest_name() {
        let text = "\nuse(func(c *kit.Car) {\n  c.Go(); c.Stop()\n})\nc.Go()\nc.Park()\nuse(func(c interface{ Go() }) {    ;c.Go() })\nuse(func(c Bay) { c := 1; c.Go() })";
        let mut function = Function::new("f", 1, 20);
        for (name, line) in [("c.Go", 12), ("c.Stop", 12), ("c.Park", 15), ("c.d.Go", 12)] {
            function.calls.push(Call::new(name, line, 3));
        }
        let mut raw: Vec<&str> = text.split('\n').collect();
        raw[6] = "use(func(c interface{ Go() }) {'é';c.Go() })";
        let mut lines = Literals::read(text, 10).type_calls(&raw, &mut function, "c");
        let told: Vec<String> = function
            .calls
            .iter()
            .map(|call| format!("{} {}:{} {:?} {}", call.name, call.line, call.column, call.receiver_type(), call.facts().receiver_untyped))
            .collect();
        let all = [
            "c.Go 12:3 Some(\"*kit.Car\") false",
            "c.Stop 12:3 Some(\"*kit.Car\") false",
            "c.Park 15:3 None false",
            "c.d.Go 12:3 None false",
            "c.Go 14:0 None false",
            "c.Go 16:35 None true",
        ];
        assert_eq!(told, all);
        assert_eq!([12, 14, 16, 17].map(|line| !lines.insert(line)), [true, false, true, false]);
    }
}
