//! A call through the fields of a name that the function knows: `club.Status.String()` is told with every name of the path.

use file_program::{Call, Function};
use js_regex::js_regex;
use lookup::LookupSet;
use model::Ordered;

use crate::text::Text;

/// The path that a line calls by, where the reading of the lines names it by its last two names (`name`). None where the
/// line has none, or several that end so, or the path is the one of a field of the receiver whose name is no head.
fn path_of<'t>(code: &'t str, name: &str, receiver: Option<&str>, is_head: impl Fn(&str) -> bool) -> Option<&'t str> {
    let mut only: Option<Option<&'t str>> = None;
    for path in js_regex!(r"(?<![\w.)\]])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)\s*\(", "g").match_all(code).filter_map(|found| found.get(1)) {
        let Some(before) = path.strip_suffix(name).and_then(|before| before.strip_suffix('.')) else { continue };
        let head = before.split('.').next().unwrap_or_default();
        let field = name.split('.').next().unwrap_or_default();
        let told = (is_head(head) && (Some(before) != receiver || is_head(field))).then_some(path);
        if only.is_some_and(|only| only != told) {
            return None;
        }
        only = Some(told);
    }
    only.flatten()
}

/// Names the calls of a function by their whole paths. Two that have one name then are one call.
///
// port: src/extractors/plugins/go/head-paths.ts#withHeadPathNames@39c8328e226e
#[inline(never)]
pub fn name_paths<'t>(function: &mut Function<'t>, text: &Text<'t>, receiver: Option<&'t str>, declared: &Ordered<&'t str, ()>) {
    let receiver_head = receiver.filter(|name| *name != "_");
    let params: LookupSet<&str> = function.params.iter().map(|param| &*param.name).filter(|name| *name != "_").collect();
    if declared.is_empty() && params.is_empty() && receiver_head.is_none() {
        return;
    }
    let is_typed = |name: &str| params.contains(name) || receiver_head == Some(name);
    let is_head = |name: &str| declared.contains(name) || is_typed(name);
    let rename = |call: &mut Call<'t>| -> bool {
        if !call.receiver_cut || call.facts().is_passed || call.name.matches('.').count() != 1 {
            return false;
        }
        let Some(path) = path_of(text.blanked((call.line as usize).wrapping_sub(1)), &call.name, receiver, is_head) else { return false };
        // A name whose type is not written keeps the two names as what the call may be.
        let short = std::mem::replace(&mut call.name, path.into());
        if !is_typed(path.split('.').next().unwrap_or_default()) {
            let facts = call.facts_mut();
            if facts.receiver_type.is_some() || facts.bound_locally || facts.receiver_untyped {
                facts.order.push(("fallbackName", "receiverFrom"));
            }
            facts.fallback_name = Some(short);
        }
        call.receiver_cut = false;
        true
    };
    let renamed: Vec<bool> = function.calls.iter_mut().map(rename).collect();
    // A call that is held back as noise has the name too when it comes back.
    function.calls.held_mut().for_each(|call| {
        rename(call);
    });
    if !renamed.contains(&true) {
        return;
    }
    let key = |call: &Call<'t>| (call.name.clone(), call.facts().is_passed, call.facts().bound_locally);
    let mut seen: LookupSet<_> = function.calls.iter().zip(&renamed).filter(|(_, is_renamed)| !**is_renamed).map(|(call, _)| key(call)).collect();
    let mut renamed = renamed.into_iter();
    function.calls.retain(|call| !renamed.next().unwrap_or_default() || seen.insert(key(call)));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;
    use file_program::Param;

    fn cut<'t>(name: &'static str, line: u32) -> Call<'t> {
        let mut call = Call::new(name, line, 0);
        call.receiver_cut = true;
        call
    }

    #[test]
    fn a_call_is_named_from_its_head_on() {
        let source = "func (s *Svc) f(club *Club) {\n for _, c := range x { c.Status.String(\"a.b.c(\") }\n club.Kit.Size(); s.repo.Find(); s.repo.db.Find(); pkg.Store.Load()\n club.A.Go(); c.A.Go(); club.Status.String()\n club.Kit.Size()\n c := s.c.Load()\n}";
        with_text(source, |text| {
            let mut function = Function::new("f", 1, 7);
            function.params.push(Param { name: "club".into(), of: Some("*Club".into()), ..Param::default() });
            for (name, line) in [
                ("Status.String", 2),
                ("Kit.Size", 3),
                ("repo.Find", 3),
                ("db.Find", 3),
                ("Store.Load", 3),
                ("A.Go", 4),
                ("Status.String", 4),
                ("Kit.Size", 5),
                ("c.Load", 6),
            ] {
                function.calls.push(cut(name, line));
            }
            function.calls.hold(cut("Kit.Size", 3));
            let mut declared = Ordered::default();
            declared.set("c", ());
            name_paths(&mut function, text, Some("s"), &declared);
            let told: Vec<String> = function.calls.iter().map(|call| format!("{} {} {:?}", call.name, call.receiver_cut, call.facts().fallback_name)).collect();
            let all = [
                "c.Status.String false Some(\"Status.String\")",
                "club.Kit.Size false None",
                "repo.Find true None",
                "s.repo.db.Find false None",
                "Store.Load true None",
                "A.Go true None",
                "club.Status.String false None",
                "s.c.Load false None",
            ];
            assert_eq!(told, all);
            assert_eq!(function.calls.held().next().map(|call| &*call.name), Some("club.Kit.Size"));
        });
    }

    #[test]
    fn what_a_call_may_be_stands_behind_the_type_that_it_has_already() {
        with_text("func f() {\n c.Kit.Size()\n c.Kit.Wash()\n}", |text| {
            let mut function = Function::new("f", 1, 4);
            let mut typed = cut("Kit.Size", 2);
            typed.facts_mut().receiver_type = Some("*Kit".into());
            function.calls.push(typed);
            function.calls.push(cut("Kit.Wash", 3));
            let mut declared = Ordered::default();
            declared.set("c", ());
            name_paths(&mut function, text, None, &declared);
            assert_eq!(function.calls.iter().map(|call| call.facts().order.len()).collect::<Vec<_>>(), [1, 0]);
        });
    }
}
