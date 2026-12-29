use super::actions::Actions;
use super::factories::Section;
use super::registry::Stores;
use crate::dispatch::children::Children;
use crate::prop_values::constant_value;
use js_regex::js_regex;
use link_api::{NotAnswered, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot, Usage};
use link_shared::written::after_last;
use model::{said, says, CallArgOriginOrigin, CallInfo, Confidence, FileId, Str};
use std::cell::OnceCell;

/// Before the key of a mutation that `mapMutations` binds to a name.
const OF_MUTATION: &str = "commit:";

/// Before a key that the root store is asked for (`{ root: true }`).
const OF_ROOT: char = '/';

/// The links of `vuex-action`: from `store.dispatch('club/load')` to the action `load` of the module that a store registers as
/// `club`, and from `store.commit('club/SET')` to its mutation. The two sides share only that text.
// port: src/extractors/plugins/javascript/vuex.ts#VuexDispatchResolver.resolve@e29f18577810
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let Some(stores) = Stores::of(cx)? else { return Ok(Vec::new()) };
    let (run, model) = (cx.run, cx.run.model());
    let mut said = Said { cx, actions: Actions::of(&stores), children: OnceCell::new(), links: Vec::new() };
    for file in cx.files() {
        for function in file.functions.of(model) {
            for call in function.calls.of(model) {
                said.by(file.file_path, || function.name.into(), call)?;
            }
        }
        for class in file.classes.of(model) {
            for method in class.methods.of(model) {
                for call in method.calls.of(model) {
                    said.by(file.file_path, || run.texts.member(run.class_name(class), method.name), call)?;
                }
            }
        }
    }
    Ok(said.links)
}

/// How a call names an action.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Verb {
    /// `store.dispatch(…)`.
    Dispatch,
    /// `commit(…)`, on what is a store by its name: `clubRepo.commit(…)` is not.
    Commit,
    /// `this.load()`, which may be an action that `mapActions` binds.
    Bound,
}

impl Verb {
    fn of(call: &str) -> Option<Verb> {
        match after_last(call, ".") {
            "dispatch" => Some(Verb::Dispatch),
            _ if call.ends_with("commit") && js_regex!(r"^(?:commit|(?:context|ctx)\.commit|(?:[\w$]+\.)*\$?\w*[sS]tore\.commit)$").test(call) => {
                Some(Verb::Commit)
            }
            _ if call.starts_with("this.") && js_regex!(r"^this\.[\w$/]+$").test(call) => Some(Verb::Bound),
            _ => None,
        }
    }
}

/// The call that names an action, and in which function it stands.
struct Saying<'t> {
    from: Spot,
    call: &'t str,
    section: Section,
}

struct Said<'s, 'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    actions: Actions<'s, 'c, 'r, 'm>,
    /// Made when the first name is one that a prop hands over.
    children: OnceCell<Children<'c, 'r, 'm>>,
    links: Vec<DispatchLink>,
}

impl<'m> Said<'_, '_, '_, 'm> {
    fn by(&mut self, file: FileId, symbol: impl Fn() -> Text, call: &'m CallInfo) -> Res<()> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let name = run.text(call.name);
        let Some(verb) = Verb::of(name) else { return Ok(()) };
        let key = said(call.key(model)).map(|key| run.text(key));
        let mapped = key.and_then(|key| key.strip_prefix(OF_MUTATION));
        let section = if mapped.is_some() || verb == Verb::Commit { Section::Mutations } else { Section::Actions };
        let saying = Saying { from: Spot { file, symbol: symbol(), line: call.line }, call: name, section };
        if let Some(key) = mapped.or(key) {
            // A name that is computed from literals has all names that it can be.
            return key.split('|').try_for_each(|key| self.say(&saying, key, None));
        }
        if verb == Verb::Bound || call.passed(model).is_some() || call.read.is_some() {
            return Ok(());
        }
        if let Some(prop) = prop_that_names(self.cx, call) {
            for (name, sites) in self.names_of_prop(file, prop)? {
                self.say(&saying, run.texts.get(name), Some(sites))?;
            }
            return Ok(());
        }
        // `store.dispatch(ACTIONS.LOAD_CLUBS)`: a constant that another file declares.
        let Some(written) = said(call.args(model).unwrap_or_default().of(model).first().copied()) else { return Ok(()) };
        match self.constant(file, run.text(written))?.and_then(Text::said) {
            Some(name) => self.say(&saying, run.texts.get(name), None),
            None => Ok(()),
        }
    }

    /// The links of one name that a call says. `usage` are the tags that hand it over.
    fn say(&mut self, saying: &Saying, written: &str, usage: Option<Vec<Usage>>) -> Res<()> {
        let texts = &self.cx.run.texts;
        let Some(written) = self.without_holes(saying.from.file, written)? else { return Ok(()) };
        let key = written.strip_prefix(OF_ROOT);
        let local = key.is_none() && matches!(saying.call, "dispatch" | "commit" | "context.dispatch" | "context.commit");
        let key = texts.keep(key.unwrap_or(&written));
        let Some(hit) = self.actions.pick(key, saying.from.file, local, saying.section)? else { return Ok(()) };
        let verb = if saying.section == Section::Mutations { "commit:" } else { "dispatch:" };
        let call_name = texts.keep(&[verb, texts.get(key)].concat());
        let mut link = |target: Spot, through: Option<(Text, FileId)>| {
            let mut link = DispatchLink::between(saying.from, call_name, target, Confidence::Inferred);
            link.via_type = through.map(|(class, file)| (class, Some(file)));
            link.via_usage.clone_from(&usage);
            self.links.push(link);
        };
        if let Some(function) = hit.function {
            link(Spot { file: hit.file, symbol: function.name.into(), line: function.line }, None);
        }
        hit.methods.iter().for_each(|method| link(method.at, method.through));
        Ok(())
    }

    /// The name with the constants that it is made of (`${types.CLUB}/load`). None where one of them is not known.
    fn without_holes(&self, file: FileId, written: &str) -> Result<Option<String>, NotAnswered> {
        let mut filled = String::new();
        let mut from = 0;
        for hole in js_regex!(r"\$\{([^}]+)\}", "g").match_all(written) {
            let Some(value) = self.constant(file, hole.get(1).unwrap_or_default())? else { return Ok(None) };
            filled.push_str(&written[from..hole.start()]);
            filled.push_str(self.cx.run.texts.get(value));
            from = hole.end();
        }
        filled.push_str(&written[from..]);
        Ok(Some(filled))
    }

    fn constant(&self, file: FileId, written: &str) -> Result<Option<Text>, NotAnswered> {
        constant_value(self.cx.run, &|source, from| self.cx.resolve_target(source, from), file, written)
    }

    /// The names that the users of a component bind its prop to, each with the tags that do.
    fn names_of_prop(&self, component: FileId, prop: Str) -> Result<Vec<(Text, Vec<Usage>)>, NotAnswered> {
        let children = link_api::once_or_try(&self.children, || Children::of(self.cx))?;
        let names = children.prop_literals(component, prop.into())?.names.into_iter();
        let usage = |site: link_api::Site| Usage { file: site.file, line: site.line, through: Vec::new() };
        Ok(names.map(|(name, sites)| (name, sites.into_iter().map(usage).collect())).collect())
    }
}

/// The prop that a call takes the name of its action from: `dispatch(props.loadKey)`, and not one that something is done to first.
// port: src/extractors/plugins/javascript/vuex.ts#propNamedAction@351ccaeb97d4
fn prop_that_names(cx: &DispatchCx, call: &CallInfo) -> Option<Str> {
    let model = cx.run.model();
    let first = call.arg_origins(model).unwrap_or_default().of(model).iter().find(|origin| origin.index == 0)?;
    let CallArgOriginOrigin::Prop(prop) = first.origin else { return None };
    let is_as_given = !says(first.field) && !says(first.transform) && first.derivation.is_none();
    said(prop.of(model).name).filter(|_| is_as_given)
}
