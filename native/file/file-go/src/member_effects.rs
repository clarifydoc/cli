//! What a function stores in and reads of the fields of its receiver and its typed names, and of the package's variables.

use file_program::{uses, Body, Function, Uses};
use js_regex::{built, JsRegex};
use lookup::{LookupMap, LookupSet};
use model::Ordered;
use std::borrow::Cow;

use crate::package;
use crate::syntax::entries;
use crate::text::Text;

/// An operator that an assignment may combine with (`+=`, `<<=`).
// port: src/extractors/plugins/go/assign-op.ts#BINARY_OP@832b2018f615
pub const BINARY_OP: &str = r"(?:<<|>>|&\^|[-+*/%&|^])";

// port: src/extractors/plugins/go/member-effects.ts#LVALUE@bc64d79d1466
const TARGET: &str = r"\*?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\[[^\]]*\])?";

/// The names that a function knows.
pub struct Known<'e, 't> {
    pub receiver: Option<&'t str>,
    /// The ones that its body binds.
    pub bound: &'e Ordered<&'t str, ()>,
    /// The package's variables whose type the file says.
    pub variables: &'e LookupMap<&'t str, Cow<'t, str>>,
}

/// The names that an assignment stores in, without the place in a collection: `a`, `club.goals`.
fn targets(statement: &str) -> impl Iterator<Item = &str> {
    // port: src/extractors/plugins/go/member-effects.ts#ASSIGN_RE@5aaad3f24177
    let assignment = built!(JsRegex::new(&[r"^\s*(", TARGET, r"(?:\s*,\s*", TARGET, r")*)\s*(?:", BINARY_OP, r"?=(?!=)|\+\+|--)"].concat(), ""));
    let all = assignment.first_group(statement).map_or_else(Vec::new, entries);
    all.into_iter().filter(|target| !target.starts_with('*')).map(|target| {
        let Some(inner) = target.strip_suffix(']') else { return target };
        let from = inner.rfind(']').map_or(0, |close| close + 1);
        inner[from..].find('[').map_or(target, |open| &target[..from + open])
    })
}

/// Adds to a function what its body stores and reads.
///
// port: src/extractors/plugins/go/member-effects.ts#goMemberEffects@f0a9b565ce01
#[inline(never)]
pub fn add_effects<'t>(function: &mut Function<'t>, text: &Text<'t>, body: &Body<'t>, known: &Known<'_, 't>) {
    let declared: LookupSet<&str> = package::variables(body.lines(), true).iter().map(|variable| variable.name).collect();
    let typed: LookupSet<&str> = {
        let params = function.params.iter().filter(|param| param.of.as_deref().is_some_and(|of| !of.is_empty()) && param.name != "_");
        let locals = function.locals.iter().filter(|local| !local.of.is_empty() && !local.soft && Some(&*local.name) != known.receiver);
        params.map(|param| &*param.name).chain(locals.map(|local| &*local.name)).collect()
    };
    let is_receiver = |name: &str| known.receiver == Some(name);
    let is_bound = |name: &str| known.bound.contains(name);
    // A variable of the package gives its type to its fields. What is stored in itself is told of the package.
    let is_typed = |name: &str| typed.contains(name) || known.variables.contains_key(name) && !is_bound(name) && !declared.contains(name) && !is_receiver(name);
    let own = known.receiver.filter(|name| *name != "_" && !is_bound(name));
    // The head of the function up to the line that opens its body names its results too.
    let is_in_head = |name: &str| {
        let row = function.line as usize - 1;
        for row in row..(row + 21).min(function.end_line as usize) {
            let line = text.plain(row);
            if uses(line, name).next().is_some() {
                return true;
            }
            if model::trim_end(line).ends_with('{') {
                break;
            }
        }
        false
    };
    let mut found = Uses::default();
    for (line, code) in (body.line..).zip(body.lines()) {
        if code.contains('.') {
            found.read_line(code, line, |name| name == "this" || Some(name) == own, is_typed);
        }
        if !code.contains(['=', '+', '-']) {
            continue;
        }
        for target in code.split([';', '{', '}']).flat_map(targets) {
            let mut parts = target.split('.');
            match (parts.next().unwrap_or_default(), parts.next(), parts.next(), parts.next()) {
                (name, None, ..) => {
                    if !is_bound(name) && !declared.contains(name) && !typed.contains(name) && !is_receiver(name) && !is_in_head(name) {
                        found.write("".into(), name, line, true);
                    }
                }
                (head, Some(field), None, _) if Some(head) == own => found.write("this".into(), field, line, false),
                (head, Some(field), None, _) => {
                    let is_param = || function.params.iter().any(|param| param.name == head);
                    if is_typed(head) && !is_receiver(head) && !(is_bound(head) && is_param()) {
                        found.write(head.into(), field, line, false);
                    }
                }
                (head, Some(middle), Some(field), None) if Some(head) == own => found.write(["this.", middle].concat().into(), field, line, false),
                _ => {}
            }
        }
    }
    function.field_writes = found.writes;
    function.field_reads = found.reads;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;
    use file_program::{FieldUse, Local, Param};

    #[test]
    fn what_a_function_stores_and_reads() {
        let source = "func (c *Club) f(p *Player, q int) (n int) { // x\n c.Name = p.Name; c.Stats.Goals++\n p.Score[1] += c.Stats.Kit.Size\n count, cache[id] = 1, 2\n n = 3\n var own int; own = 4\n q = 1; *p = x; s.a = 1; c.a.b.c = 1\n shared.Size = 0; shared = nil; loc.x <<= 2; soft.x = 1; c = nil; q.z = 1\n if a == b || c.Is() { total -= 1 }\n}";
        with_text(source, |text| {
            let mut function = Function::new("f", 1, 10);
            function.params = vec![
                Param { name: "p".into(), of: Some("*Player".into()), ..Param::default() },
                Param { name: "q".into(), of: Some("int".into()), ..Param::default() },
            ];
            let local = |name: &'static str, soft| Local { name: name.into(), of: "Kit".into(), soft, ..Local::default() };
            function.locals = vec![local("loc", false), local("soft", true)];
            let mut bound = Ordered::default();
            ["loc", "soft", "own", "q"].into_iter().for_each(|name| bound.set(name, ()));
            let mut variables = LookupMap::new();
            variables.insert("shared", Cow::Borrowed("Store"));
            add_effects(&mut function, text, &text.body(1, 10, None), &Known { receiver: Some("c"), bound: &bound, variables: &variables });
            let told = |all: &[FieldUse]| {
                all.iter()
                    .map(|one| format!("{} {}.{}{}", one.line, one.receiver, one.member, if one.in_package { " package" } else { "" }))
                    .collect::<Vec<_>>()
            };
            let writes = [
                "2 this.Name",
                "2 this.Stats.Goals",
                "3 p.Score",
                "4 .count package",
                "4 .cache package",
                "8 shared.Size",
                "8 .shared package",
                "8 loc.x",
                "9 .total package",
            ];
            assert_eq!(told(&function.field_writes), writes);
            assert_eq!(told(&function.field_reads)[..4], ["2 this.Stats", "2 this.Stats.Goals", "2 p.Name", "3 this.Stats.Kit"]);
        });
    }
}
