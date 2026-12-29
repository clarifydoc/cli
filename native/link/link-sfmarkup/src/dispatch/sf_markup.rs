use js_regex::js_regex;
use link_api::{NumberSet, NumberTable, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::{after_last, before_last};
use model::{said, trim, ClassInfo, Confidence, FileAnalysis, FileId, FunctionInfo, Language, Str, LINE_ENDS};

/// What the reader puts before the name in the target of a call: a binding of a page, a method that a component asks the server for,
/// an event that it fires, and one that it fires for the whole app.
const BINDING: &str = "vf-binding:";
const SERVER_ACTION: &str = "aura-action:";
const EVENT: &str = "aura-event:";
const APP_EVENT: &str = "aura-app-event:";

/// The links of `sf-markup`: from an Aura component or a Visualforce page to the code that it names, and from an event that a component
/// fires to the functions that handle it.
///
/// `{!c.save}` is the `save` of the controller beside the component. The members of a page are methods of the class that it says as its
/// controller and of its extensions, which are asked first. A class counts only where one file alone declares it.
// port: src/extractors/plugins/sfmarkup/resolver.ts#SfMarkupResolver.resolve@941d22903985
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let model = cx.run.model();
    if cx.files_of(Language::Sfmarkup).next().is_none() {
        return Ok(Vec::new());
    }
    let classes = Classes::of(cx);
    let mut links = Links { cx, links: Vec::new(), seen: NumberSet::default() };
    let mut bundles = Vec::new();
    for page in cx.files_of(Language::Sfmarkup) {
        let setup = page.functions.of(model).iter().find(|function| cx.run.text(function.name) == "<setup>");
        let is_aura = page.screens.of(model).first().is_some_and(|screen| cx.run.text(screen.form_type).starts_with("aura:"));
        if !is_aura {
            page_links(cx, &classes, page, setup, &mut links);
        } else if let Some(bundle) = Bundle::of(cx, page) {
            let controller = setup.and_then(|setup| *said_as(cx.run, setup, "Controller").first()?).and_then(|name| classes.named(name));
            bundle.links(controller, &mut links);
            bundles.push(bundle);
        }
    }
    event_links(&bundles, &mut links);
    Ok(links.links)
}

/// The links as they are found, each source and target once.
struct Links<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    links: Vec<DispatchLink>,
    seen: NumberSet<(Spot, FileId, Text)>,
}

impl Links<'_, '_, '_> {
    fn add(&mut self, source: Spot, call_name: Str, target: Spot, confidence: Confidence) {
        if self.seen.insert((source, target.file, target.symbol)) {
            self.links.push(DispatchLink::between(source, call_name.into(), target, confidence));
        }
    }

    fn component(&self, page: &FileAnalysis, line: u32) -> Spot {
        Spot { file: page.file_path, symbol: self.cx.run.texts.keep("<component>"), line }
    }
}

/// The names that the reader has put as marks on the code of a page: `Extension(ClubTable)`. None is an empty one.
// port: src/extractors/plugins/sfmarkup/resolver.ts#leaf@c5aa37be4b02
fn said_as<'m>(run: &Run<'m>, setup: &FunctionInfo, mark: &str) -> Vec<Option<&'m str>> {
    let marks = setup.markers(run.model()).unwrap_or_default().of(run.model()).iter();
    let named = marks.filter_map(|written| run.text(*written).strip_prefix(mark)?.strip_prefix('(')?.strip_suffix(')'));
    named.filter(|name| !name.contains(')')).map(|name| Some(trim(name)).filter(|name| !name.is_empty())).collect()
}

/// Apex does not tell upper case from lower case.
// port: src/extractors/plugins/sfmarkup/resolver.ts#lower@fe09875e5f2e
fn lower(run: &Run, name: &str) -> Text {
    run.texts.keep(&name.to_lowercase())
}

#[derive(Clone, Copy)]
struct Class<'m> {
    file: FileId,
    class: &'m ClassInfo,
}

/// The Apex classes by their name.
struct Classes<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    named: NumberTable<Text, Vec<Class<'m>>>,
}

impl<'c, 'r, 'm> Classes<'c, 'r, 'm> {
    fn of(cx: &'c DispatchCx<'r, 'm>) -> Self {
        let mut named = NumberTable::default();
        for file in cx.files_of(Language::Apex) {
            for class in file.classes.of(cx.run.model()) {
                named.push(lower(cx.run, cx.run.texts.get(cx.run.class_name(class))), Class { file: file.file_path, class });
            }
        }
        Classes { cx, named }
    }

    fn named(&self, name: &str) -> Option<Class<'m>> {
        match self.named.get(lower(self.cx.run, name))?.as_slice() {
            [only] => Some(*only),
            _ => None,
        }
    }
}

impl<'m> Class<'m> {
    fn method(self, run: &Run<'m>, name: &str) -> Option<&'m FunctionInfo> {
        let name = name.to_lowercase();
        self.class.methods.of(run.model()).iter().find(|method| run.text(method.name).to_lowercase() == name)
    }

    fn spot(self, run: &Run, method: &FunctionInfo) -> Spot {
        Spot { file: self.file, symbol: run.texts.member(run.class_name(self.class), method.name), line: method.line }
    }
}

/// The links of a Visualforce page: its elements run a method, its expressions read a getter or a method.
fn page_links<'m>(cx: &DispatchCx<'_, 'm>, classes: &Classes<'_, '_, 'm>, page: &FileAnalysis, setup: Option<&FunctionInfo>, links: &mut Links) {
    let (run, model) = (cx.run, cx.run.model());
    let Some(setup) = setup else { return };
    let controller = said_as(run, setup, "Controller").into_iter().next().flatten();
    let extensions = said_as(run, setup, "Extension").into_iter().map(Option::unwrap_or_default);
    let classes: Vec<Class> = extensions.chain(controller).filter_map(|name| classes.named(name)).collect();
    let pick = |name: &str| classes.iter().find_map(|class| Some(class.spot(run, class.method(run, name)?)));
    for element in page.interactive_elements.of(model) {
        let Some(handler) = said(element.handler) else { continue };
        if let Some(method) = pick(run.text(handler)) {
            links.add(links.component(page, element.line), handler, method, Confidence::Inferred);
        }
    }
    for call in setup.calls.of(model) {
        if !call.target.is_some_and(|target| run.text(target).starts_with(BINDING)) {
            continue;
        }
        let name = run.text(call.name);
        if let Some(method) = pick(&["get", name].concat()).or_else(|| pick(name)) {
            links.add(Spot { file: page.file_path, symbol: setup.name.into(), line: call.line }, call.name, method, Confidence::Inferred);
        }
    }
}

/// An Aura component: the folder `clubList/` with `clubList.cmp` and its scripts.
struct Bundle<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    page: &'m FileAnalysis,
    stem: &'m str,
    controller: Option<FileId>,
    helper: Option<FileId>,
    renderer: Option<FileId>,
}

impl<'c, 'r, 'm> Bundle<'c, 'r, 'm> {
    fn of(cx: &'c DispatchCx<'r, 'm>, page: &'m FileAnalysis) -> Option<Self> {
        let path = cx.run.path(page.file_path);
        let component = path.strip_suffix(".cmp").or_else(|| path.strip_suffix(".app"))?;
        let stem = after_last(component, "/");
        let script = |kind: &str| cx.file(&[component, kind, ".js"].concat());
        // TypeScript finds no component below a folder with a line break in its name.
        let is_component = !stem.is_empty() && !before_last(component, "/").contains(LINE_ENDS);
        is_component.then(|| Bundle { cx, page, stem, controller: script("Controller"), helper: script("Helper"), renderer: script("Renderer") })
    }

    /// The function `name` of a script, which its reader calls `clubListHelper.name`.
    fn function(&self, file: Option<FileId>, kind: &str, name: &str) -> Option<Spot> {
        let (run, file) = (self.cx.run, file?);
        let name = run.texts.find(&[self.stem, kind, ".", name].concat())?;
        run.analysis(file).functions.of(run.model()).iter().find(|function| function.name == name).map(|function| Spot::of(file, function))
    }

    fn handler(&self, name: Str) -> Option<Spot> {
        self.function(self.controller, "Controller", self.cx.run.text(name))
    }

    fn links(&self, controller: Option<Class<'m>>, links: &mut Links) {
        let (run, model) = (self.cx.run, self.cx.run.model());
        for element in self.page.interactive_elements.of(model) {
            let Some(handler) = said(element.handler) else { continue };
            if let Some(target) = self.handler(handler) {
                links.add(links.component(self.page, element.line), handler, target, Confidence::Inferred);
            }
        }
        for file in [self.controller, self.helper, self.renderer].into_iter().flatten() {
            for function in run.analysis(file).functions.of(model) {
                for call in function.calls.of(model) {
                    let source = Spot { line: call.line, ..Spot::of(file, function) };
                    if let Some(action) = call.target.and_then(|target| run.text(target).strip_prefix(SERVER_ACTION)) {
                        // Only a method that the class opens to components is one.
                        let is_open = |method: &&FunctionInfo| {
                            method.decorators.of(model).iter().any(|decorator| js_regex!(r"^auraenabled\b", "i").test(run.text(*decorator)))
                        };
                        let asked = controller.and_then(|class| Some(class.spot(run, class.method(run, action).filter(is_open)?)));
                        if let Some(method) = asked {
                            links.add(source, call.name, method, Confidence::Extracted);
                        }
                        continue;
                    }
                    let name = run.text(call.name);
                    let Some(called) = js_regex!(r"^(?:helper|this)\.([A-Za-z_]\w*)$").first_group(name) else { continue };
                    // `this` is the helper only in the helper itself.
                    if name.starts_with("this.") && Some(file) != self.helper {
                        continue;
                    }
                    if let Some(target) = self.function(self.helper, "Helper", called) {
                        links.add(source, call.name, target, Confidence::Inferred);
                    }
                }
            }
        }
    }
}

/// What a component binds to an event, in lower case.
struct Bound {
    handler: Str,
    event: Text,
    /// The component whose tag it is, without its namespace.
    component: Text,
    is_handler_tag: bool,
}

/// The links of the events. One of a component goes to what each component binds to it that shows this one: on its tag, or in an
/// `<aura:handler name=…>`. One of the app goes to every `<aura:handler event=…>` for it.
// port: src/extractors/plugins/sfmarkup/resolver.ts#SfMarkupResolver.eventLinks@4c37df0a75f4
fn event_links(bundles: &[Bundle], links: &mut Links) {
    let run = links.cx.run;
    let model = run.model();
    let leaf_of = |component: &str| run.texts.keep(after_last(&component.to_lowercase(), ":"));
    let bound_in = |bundle: &Bundle| -> Vec<Bound> {
        let elements = bundle.page.interactive_elements.of(model).iter();
        let bound = elements.filter_map(|element| {
            let component = element.component.map_or("", |component| run.text(component));
            let is_handler_tag = component == "aura:handler";
            Some(Bound { handler: said(element.handler)?, event: lower(run, run.text(element.event)), component: leaf_of(component), is_handler_tag })
        });
        bound.collect()
    };
    let shown_in = |bundle: &Bundle| -> NumberSet<Text> {
        let elements = bundle.page.interactive_elements.of(model).iter().map(|element| leaf_of(element.component.map_or("", |component| run.text(component))));
        let components = bundle.page.sub_components.of(model).iter().map(|component| leaf_of(run.text(component.name)));
        elements.chain(components).collect()
    };
    let parents: Vec<(&Bundle, Vec<Bound>, NumberSet<Text>)> = bundles.iter().map(|bundle| (bundle, bound_in(bundle), shown_in(bundle))).collect();
    for (number, source) in bundles.iter().enumerate() {
        let stem = lower(run, source.stem);
        for file in [source.controller, source.helper, source.renderer].into_iter().flatten() {
            for function in run.analysis(file).functions.of(model) {
                for call in function.calls.of(model) {
                    let target = call.target.map_or("", |target| run.text(target));
                    let named = |kind: &str| target.strip_prefix(kind).filter(|name| !name.is_empty());
                    let (event, of_app) = match (named(EVENT), named(APP_EVENT)) {
                        (Some(event), _) => (lower(run, event), false),
                        (None, Some(event)) => (lower(run, &["app:", event].concat()), true),
                        (None, None) => continue,
                    };
                    for (place, (parent, bound, shown)) in parents.iter().enumerate() {
                        let is_shown = |bound: &Bound| bound.component == stem || (bound.is_handler_tag && place != number && shown.contains(&stem));
                        for bound in bound.iter().filter(|bound| bound.event == event && (of_app || is_shown(bound))) {
                            if let Some(handler) = parent.handler(bound.handler) {
                                links.add(Spot { line: call.line, ..Spot::of(file, function) }, call.name, handler, Confidence::Inferred);
                            }
                        }
                    }
                }
            }
        }
    }
}
