//! The members of an object that is handed through the factories of a store.

use crate::basics::names::{after_last, head_of_name, is_name};
use crate::groups::add_once;
use crate::tail::{LinkId, Links, Tail};
use crate::{Cx, Link, Res, Site};
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Text};
use model::{Confidence, FileId, FunctionInfo, Id, SymbolLinkRelation, SymbolLinkStrategy};

/// How many calls the object is followed through behind the first one.
const HOPS: u32 = 3;

/// A call by the function that makes it, its line and its name.
type Place = (FileId, Text, u32, Text);

/// A function and its file.
type Function = (FileId, Id<FunctionInfo>);

/// Adds the links to the members of an object that is handed through the factories of a store. The factory stood in for such a
/// member (`factory-via`): once the member is found, the stand-in of the same call goes out of the list, before the new links
/// come in. Nothing goes where nothing is found.
///
/// The screen calls `clubStore.actions.updateOne(club)`. The store returns `useStore("club", api.clubs)`, and `useStore` hands
/// its `api` on to the factory whose `updateOne` calls `api.updateOne(…)`. So the call means `api.clubs.updateOne`, read where
/// the chain is written.
// port: src/core/symbol-linker.ts#handedClientLinks@4cb12673e783
pub(in crate::tail) fn handed_client_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let (run, model, texts) = (cx.run, cx.run.model(), &cx.run.texts);
    let stand_ins: Vec<LinkId> = tail.links.iter().filter(|(_, link)| link.strategy == SymbolLinkStrategy::FactoryVia).map(|(id, _)| id).collect();
    if stand_ins.is_empty() {
        return Ok(());
    }
    let calls = Calls::of(cx, &tail.links);
    let mut found: Vec<Link> = Vec::new();
    for link in stand_ins.iter().map(|link| tail.links.get(*link)) {
        let name = texts.get(link.call_name);
        let Some((file, factory)) = calls.function_at(link.target_file, link.target_symbol).filter(|_| name.contains('.')) else { continue };
        let Some(leaf) = texts.find(after_last(name, ".")) else { continue };
        let of = factory.of(model);
        for call in of.calls.of(model) {
            let Some(args) = call.args(model) else { continue };
            let Some(next) = calls.reached((file, of.name.into(), call.line, call.name.into())) else { continue };
            for (index, arg) in args.of(model).iter().map(|arg| run.text(*arg)).enumerate() {
                // A chain that the factory itself holds. What its own parameter is, its caller says.
                let head = head_of_name(arg);
                if !js_regex!(r"^[\w$]+(?:\.[\w$]+)+$").test(arg) || of.params.of(model).iter().any(|param| run.text(param.name) == head) {
                    continue;
                }
                let mut members = Vec::new();
                calls.members_called(next, index, leaf, 0, &mut NumberSet::default(), &mut members);
                for member in members {
                    let name = texts.keep(&[arg, ".", texts.get(member)].concat());
                    let Some(target) = cx.resolve_call_to_definition(Site::unwritten(file, of.name.into(), name, call.line))? else { continue };
                    if target.strategy == SymbolLinkStrategy::FactoryVia || target.by_name_alone() {
                        continue;
                    }
                    found.push(Link {
                        source_file: link.source_file,
                        source_symbol: link.source_symbol,
                        source_line: link.source_line,
                        call_name: link.call_name,
                        confidence: Some(Confidence::Inferred),
                        ..target
                    });
                }
            }
        }
    }
    if found.is_empty() {
        return Ok(());
    }
    // The stand-in goes, else the call reaches whatever the factory itself calls too.
    let mut answered: NumberSet<Place> = NumberSet::default();
    found.iter().for_each(|link| {
        answered.insert(place_of(link));
    });
    tail.links.retain(|_, link| link.strategy != SymbolLinkStrategy::FactoryVia || !answered.contains(&place_of(link)));
    for link in found {
        tail.links.add(link);
    }
    Ok(())
}

fn place_of(link: &Link) -> Place {
    (link.source_file, link.source_symbol, link.source_line, link.call_name)
}

/// What each call means, by its place: the last link of it counts.
struct Calls<'r, 'm> {
    cx: Cx<'r, 'm>,
    targets: NumberMap<Place, (FileId, Text)>,
}

impl<'r, 'm> Calls<'r, 'm> {
    fn of(cx: Cx<'r, 'm>, links: &Links) -> Self {
        let is_call = |link: &&Link| !matches!(link.relation, SymbolLinkRelation::Reference | SymbolLinkRelation::Decorates);
        let mut targets = NumberMap::default();
        for link in links.iter().map(|(_, link)| link).filter(is_call) {
            targets.insert(place_of(link), (link.target_file, link.target_symbol));
        }
        Calls { cx, targets }
    }

    /// The function of the symbol, no method: of several the last one.
    fn function_at(&self, file: FileId, symbol: Text) -> Option<Function> {
        self.cx.functions_named(file, symbol).next_back().map(|function| (file, function))
    }

    fn reached(&self, call: Place) -> Option<Function> {
        let (file, symbol) = *self.targets.get(&call)?;
        self.function_at(file, symbol)
    }

    /// The members that the functions `leaf` inside the given one call on its parameter, and those of the functions that it
    /// hands the parameter on to. `seen` holds the parameters that are looked at already.
    ///
    /// It is `usesOf` of `handedClientLinks`.
    fn members_called(
        &self,
        (file, function): Function,
        index: usize,
        leaf: Text,
        depth: u32,
        seen: &mut NumberSet<(FileId, Text, usize)>,
        members: &mut Vec<Text>,
    ) {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = function.of(model);
        let Some(param) = of.params.of(model).get(index).map(|param| param.name).filter(|name| is_name(run.text(*name))) else { return };
        if depth > HOPS || !seen.insert((file, of.name.into(), index)) {
            return;
        }
        for inner in self.cx.functions_named(file, leaf).filter(|inner| *inner != function).map(|inner| inner.of(model)) {
            let is_inside = inner.line >= of.line && inner.end_line <= of.end_line;
            // A parameter of the name that is the inner function's own hides the one of the factory.
            if !is_inside || inner.params.of(model).iter().any(|own| own.name == param) {
                continue;
            }
            for call in inner.calls.of(model) {
                let member = run.text(call.name).split_once('.').filter(|(head, member)| *head == run.text(param) && is_name(member));
                if let Some((_, member)) = member {
                    add_once(members, run.texts.keep(member));
                }
            }
        }
        for call in of.calls.of(model) {
            let Some(at) = call.args(model).and_then(|args| args.of(model).iter().position(|arg| *arg == param)) else { continue };
            if let Some(next) = self.reached((file, of.name.into(), call.line, call.name.into())) {
                self.members_called(next, at, leaf, depth + 1, seen, members);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{after, from_to};
    use super::*;
    use crate::tests::{borrowed, call, fields, function, functions, list, param, params, with_run, Given};
    use link_api::Hooks;

    fn called(name: &str, line: u32, args: &[&str]) -> String {
        call(name, line, &list("args", &args.iter().map(|arg| format!(r#""{arg}""#)).collect::<Vec<_>>()))
    }

    fn with(own: &[&str], made: &[String]) -> String {
        fields(&[&params(&own.iter().map(|name| param(name, "")).collect::<Vec<_>>()), &list("calls", made)])
    }

    /// The screen calls `store.actions.save` on what `clubStore` of `store.ts` gives, and that hands these to `useStore` on line
    /// 2. The rows are the functions of `use.ts`. `store.ts` declares `api.clubs.put` and `api.clubs.post`.
    fn asked(handed: &[&str], rows: &[String], more: &[(&str, &str)]) -> Vec<String> {
        let own = with(&["own"], &[call("useStore", 2, ""), called("useStore", 2, handed), call("useStore", 3, "")]);
        let store = [function("clubStore", [1, 9], &own), function("api.clubs.put", [11, 12], ""), function("api.clubs.post", [13, 14], "")];
        let files = [("club.ts", functions(&[function("play", [1, 9], "")])), ("store.ts", functions(&store)), ("use.ts", functions(rows))];
        with_run(Given::of(&Hooks::NONE, "", &borrowed(&files)), |cx| {
            let stand_in = |name| Link { strategy: SymbolLinkStrategy::FactoryVia, ..from_to(cx, ("club.ts", "play", 5, name), ("store.ts", "clubStore")) };
            let mut links = vec![stand_in("store.actions.save"), stand_in("store.other"), stand_in("save")];
            links.push(from_to(cx, ("store.ts", "clubStore", 2, "useStore"), ("use.ts", "useStore")));
            links.extend(more.iter().map(|(from, to)| from_to(cx, ("use.ts", from, 9, to), ("use.ts", to))));
            let all = after(cx, &links, handed_client_links);
            // The first of the stand-ins is the one in question: whether it stands, and what came.
            let kept = links.len() - usize::from(!all[0].starts_with(STAND_IN));
            all.iter().take(1).filter(|link| *link == STAND_IN).chain(&all[kept..]).cloned().collect()
        })
    }

    const STAND_IN: &str = "club.ts play:5 store.actions.save > store.ts clubStore:0";
    const PUT: &str = "club.ts play:5 store.actions.save > store.ts api.clubs.put:11";
    const POST: &str = "club.ts play:5 store.actions.save > store.ts api.clubs.post:13";

    /// A function `save` on these lines with these parameters of its own.
    fn save(lines: [u32; 2], own: &[&str], names: &[&str]) -> String {
        function("save", lines, &with(own, &names.iter().map(|name| call(name, lines[0], "")).collect::<Vec<_>>()))
    }

    #[test]
    fn a_member_of_the_object_that_is_handed_over_takes_the_place_of_the_factory() {
        let of = |handed: &[&str], inner: String| asked(handed, &[function("useStore", [1, 19], &with(&["key", "api"], &[])), inner], &[]);
        let handed = ["k", "api.clubs"];
        assert_eq!(of(&handed, save([3, 4], &["club"], &["api.put", "api.post", "api.put"])), [PUT, POST]);
        assert_eq!(of(&handed, save([3, 4], &["club"], &["api.none", "api", "api.a.put", "key.put", "put"])), [STAND_IN]);
        assert_eq!(of(&handed, save([3, 4], &["api"], &["api.put"])), [STAND_IN], "its own parameter hides the one of the factory");
        assert_eq!(of(&handed, save([20, 21], &[], &["api.put"])), [STAND_IN], "it stands beside the factory");
        assert_eq!(of(&handed, function("load", [3, 4], &with(&[], &[call("api.put", 3, "")]))), [STAND_IN]);
        for other in ["clubs", "own.clubs", "api.clubs()", ".clubs", ""] {
            assert_eq!(of(&["k", other], save([3, 4], &[], &["api.put"])), [STAND_IN], "{other}");
        }
    }

    #[test]
    fn the_object_is_followed_through_what_hands_it_on() {
        let hop = |name: &str, line: u32, to: &str| function(name, [line, line + 8], &with(&["api"], &[called(to, 9, &["api"])]));
        let store = |to: &str| function("useStore", [1, 9], &with(&["key", "api"], &[called(to, 9, &["1", "api"]), called(to, 9, &["api"])]));
        let last = |line: u32| function("d", [line, line + 8], &with(&["api"], &[called("useStore", 9, &["1", "api"])]));
        let handed = ["k", "api.clubs"];
        // `api` is the second argument in the first call of `a`, which has one parameter alone.
        let rows = [store("a"), hop("a", 21, "b"), hop("b", 31, "c"), hop("c", 41, "d"), last(51)];
        let of = |inner: String, more: &[(&str, &str)]| asked(&handed, &[&rows[..], &[inner]].concat(), more);
        let more = [("useStore", "a"), ("a", "b"), ("b", "c"), ("c", "d"), ("d", "useStore")];
        assert_eq!(of(save([22, 23], &[], &["api.put"]), &more), [PUT]);
        assert_eq!(of(save([42, 43], &[], &["api.put"]), &more), [PUT], "three calls on");
        assert_eq!(of(save([52, 53], &[], &["api.put"]), &more), [STAND_IN], "four calls on");
        assert_eq!(of(save([22, 23], &[], &["api.put"]), &more[1..]), [STAND_IN], "nobody knows what `a` is");
    }

    #[test]
    fn a_function_that_is_reached_again_is_read_once() {
        let rows = [function("useStore", [1, 9], &with(&["key", "api"], &[called("useStore", 9, &["1", "api"])])), save([2, 3], &[], &["api.put"])];
        assert_eq!(asked(&["k", "api.clubs"], &rows, &[("useStore", "useStore")]), [PUT]);
    }
}
