//! `contract-call`: the function of a contract that a frontend names (`useReadContract({ abi: clubAbi, functionName: 'rosterOf' })`).
//! The name of the ABI says which contract it is; without one every contract that has the function may be meant, and each is
//! linked as one of several.

use super::Spans;
use crate::dispatch::targets::innermost_at;
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::is_test_file;
use model::{said, ClassInfo, ClassInfoKind, Confidence, ContractCallSite, FileAnalysis, FileId, FunctionInfo, Language, Num, Str};
use std::cell::OnceCell;

/// To how many functions one call is linked.
const MAX_TARGETS: usize = 8;

/// A class of a contract, where it is declared.
#[derive(Clone, Copy)]
struct Home<'m> {
    file: FileId,
    class: &'m ClassInfo,
    /// Whether its folder says that it stands in for a real one: a mock, a script, a library that is brought along.
    is_support: bool,
    /// The same, or a test.
    is_apart: bool,
}

/// A function that a frontend can name.
#[derive(Clone, Copy)]
struct Member<'m> {
    home: Home<'m>,
    function: &'m FunctionInfo,
}

/// The contracts of the run.
struct Contracts<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    /// The classes by their name, in the order in which a name first appears.
    classes: Vec<(Text, Vec<Home<'m>>)>,
    by_name: NumberMap<Text, usize>,
    by_function: NumberMap<Str, Vec<Member<'m>>>,
    /// The names of `classes` in small letters.
    lowered: OnceCell<Vec<String>>,
}

/// The links of `contract-call`.
// port: src/extractors/plugins/javascript/contract-calls.ts#JsContractCallResolver.resolve@ae621900d31d
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut links = Vec::new();
    let calls_of = |file: &FileAnalysis| file.contract_calls(model).unwrap_or_default();
    let mut callers = cx.files().filter(|file| file.language != Language::Solidity && !calls_of(file).is_empty()).peekable();
    if callers.peek().is_none() {
        return Ok(links);
    }
    let contracts = Contracts::of(cx);
    if contracts.by_function.is_empty() {
        return Ok(links);
    }
    let spans = Spans::of(cx);
    let mut seen: NumberSet<(FileId, Text, Spot)> = NumberSet::default();
    for file in callers {
        let is_test = is_test_file(run.path(file.file_path), file.language, run);
        for site in calls_of(file).of(model) {
            let Some(from) = innermost_at(spans.in_file(run, file.file_path), site.line) else { continue };
            let Some((candidates, confidence)) = contracts.meant(site, is_test)? else { continue };
            for member in contracts.fitting(candidates, site.arg_count).into_iter().take(MAX_TARGETS) {
                let symbol = run.texts.member(run.class_name(member.home.class), site.function_name);
                let target = Spot { file: member.home.file, symbol, line: member.function.line };
                if seen.insert((file.file_path, from.symbol, target)) {
                    let call_name = said(site.abi).map_or(site.function_name.into(), |abi| run.texts.member(abi.into(), site.function_name));
                    let source = Spot { line: site.line, ..from.at(file.file_path) };
                    links.push(DispatchLink::between(source, call_name, target, confidence));
                }
            }
        }
    }
    Ok(links)
}

/// Whether a frontend can name the function: no constructor, and none that is internal or private.
fn is_callable(class: Text, function: &FunctionInfo) -> bool {
    function.name != class && function.is_exported
}

impl<'c, 'r, 'm> Contracts<'c, 'r, 'm> {
    fn of(cx: &'c DispatchCx<'r, 'm>) -> Self {
        let (run, model) = (cx.run, cx.run.model());
        let mut contracts = Contracts { cx, classes: Vec::new(), by_name: NumberMap::default(), by_function: NumberMap::default(), lowered: OnceCell::new() };
        for file in cx.files_of(Language::Solidity) {
            let path = run.path(file.file_path);
            let is_support = js_regex!(r"(?:^|\/)(?:mocks?|test|tests|script|scripts|lib|node_modules|vendor)\/|\.[ts]\.sol$", "i").test(path);
            let is_apart = is_support || is_test_file(path, Language::Solidity, run);
            for class in file.classes.of(model) {
                let (name, home) = (run.class_name(class), Home { file: file.file_path, class, is_support, is_apart });
                let place = *contracts.by_name.entry(name).or_insert(contracts.classes.len());
                match contracts.classes.get_mut(place) {
                    Some((_, homes)) => homes.push(home),
                    None => contracts.classes.push((name, vec![home])),
                }
                for function in class.methods.of(model).iter().filter(|function| is_callable(name, function)) {
                    contracts.by_function.entry(function.name).or_default().push(Member { home, function });
                }
            }
        }
        contracts
    }

    fn homes(&self, class: Text) -> &[Home<'m>] {
        self.by_name.get(&class).map_or(&[], |place| &self.classes[*place].1)
    }

    /// The functions that a call may mean, and how sure that is. None where nothing has the function, or no contract the name
    /// of the ABI: that of a contract outside the project links nothing.
    fn meant(&self, site: &ContractCallSite, is_test: bool) -> Res<Option<(Vec<Member<'m>>, Confidence)>> {
        let run = self.cx.run;
        let named = self.by_function.get(&site.function_name).into_iter().flatten();
        let named: Vec<Member> = named.filter(|member| is_test || !member.home.is_apart).copied().collect();
        if named.is_empty() {
            return Ok(None);
        }
        let Some(abi) = said(site.abi) else {
            // An interface counts only where no contract that implements it has the function.
            let is_declared_again = |of: &Member| of.is_interface() && named.iter().any(|member| !member.is_interface() && self.states_base(member, of));
            let meant = named.iter().filter(|member| !is_declared_again(member)).copied().collect();
            return Ok(Some((meant, Confidence::Ambiguous)));
        };
        let narrowed = self.of_abi(run.text(abi), site.function_name.into(), is_test)?;
        let Some(first) = narrowed.first() else { return Ok(None) };
        let class = |member: &Member| run.class_name(member.home.class);
        let is_one = narrowed.iter().all(|member| class(member) == class(first));
        Ok(Some((narrowed, if is_one { Confidence::Inferred } else { Confidence::Ambiguous })))
    }

    fn states_base(&self, member: &Member, base: &Member) -> bool {
        let (class, base) = (member.home.class, self.cx.run.class_name(base.home.class));
        said(class.extends).is_some_and(|extends| extends == base) || class.implements.of(self.cx.run.model()).iter().any(|name| *name == base)
    }

    /// What the contracts answer to the function that the name of an ABI spells: `clubAbi` is `Club`, else each contract
    /// whose name ends with it, else each whose name starts with it.
    fn of_abi(&self, abi: &str, function: Text, is_test: bool) -> Res<Vec<Member<'m>>> {
        let run = self.cx.run;
        let stem = &abi[..js_regex!(r"(?:Abi|ABI|Contract|__factory)$").exec(abi, 0).map_or(abi.len(), |ending| ending.start())];
        let stem = stem.strip_prefix('I').filter(|rest| rest.starts_with(|c: char| c.is_ascii_uppercase())).unwrap_or(stem).to_lowercase();
        if stem.is_empty() {
            return Ok(Vec::new());
        }
        let lowered = self.lowered.get_or_init(|| self.classes.iter().map(|(name, _)| run.texts.get(*name).to_lowercase()).collect());
        let is_contract = |home: &Home| home.class.kind != Some(ClassInfoKind::Interface) && (is_test || !home.is_support);
        for is_named in [|name: &str, stem: &str| name == stem, |name: &str, stem: &str| name.ends_with(stem), |name: &str, stem: &str| name.starts_with(stem)]
        {
            let mut narrowed: Vec<Member> = Vec::new();
            let mut places: NumberMap<(FileId, u32), usize> = NumberMap::default();
            for ((name, homes), lowered) in self.classes.iter().zip(lowered) {
                if !is_named(lowered, &stem) || !homes.iter().any(is_contract) {
                    continue;
                }
                for member in self.answered_by(*name, function)?.into_iter().filter(|member| is_test || !member.home.is_apart) {
                    // Two contracts can have one function from a base. It keeps its first place, as the last of them has it.
                    let place = *places.entry((member.home.file, member.function.line)).or_insert(narrowed.len());
                    match narrowed.get_mut(place) {
                        Some(known) => *known = member,
                        None => narrowed.push(member),
                    }
                }
            }
            if !narrowed.is_empty() {
                return Ok(narrowed);
            }
        }
        Ok(Vec::new())
    }

    /// The declarations of the function that the contracts of a name answer to: their own, else those of a base.
    fn answered_by(&self, class: Text, function: Text) -> Res<Vec<Member<'m>>> {
        let run = self.cx.run;
        let mut answered = Vec::new();
        for home in self.homes(class) {
            for declared in self.cx.members.declared(class, home.file, function)? {
                let owner = run.class_name(declared.class);
                if !is_callable(owner, declared.method) {
                    continue;
                }
                if let Some(home) = self.homes(owner).iter().find(|home| home.file == declared.file) {
                    answered.push(Member { home: *home, function: declared.method });
                }
            }
        }
        Ok(answered)
    }

    /// Of the overloads that one contract has of the function those that take so many arguments. The functions of a contract
    /// stand together then.
    fn fitting(&self, candidates: Vec<Member<'m>>, arguments: Option<Num>) -> Vec<Member<'m>> {
        let Some(arguments) = arguments else { return candidates };
        let mut groups: Vec<Vec<Member>> = Vec::new();
        let mut places: NumberMap<(FileId, Text), usize> = NumberMap::default();
        for member in candidates {
            let class = self.cx.run.class_name(member.home.class);
            let place = *places.entry((member.home.file, class)).or_insert(groups.len());
            match groups.get_mut(place) {
                Some(group) => group.push(member),
                None => groups.push(vec![member]),
            }
        }
        let fitting = |group: Vec<Member<'m>>| match group.len() {
            1 => group,
            _ => {
                let functions: Vec<_> = group.iter().map(|member| member.function).collect();
                self.cx.members.fitting(&functions, arguments.get()).into_iter().map(|place| group[place]).collect()
            }
        };
        groups.into_iter().flat_map(fitting).collect()
    }
}

impl Member<'_> {
    fn is_interface(&self) -> bool {
        self.home.class.kind == Some(ClassInfoKind::Interface)
    }
}
