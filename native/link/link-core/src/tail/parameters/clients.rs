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
