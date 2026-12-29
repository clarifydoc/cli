//! Spring Web Flow: a flow is an XML file of states. A state shows a JSP, and an event of an element there leads through the
//! transitions of the flow to other states, which run methods of beans. No call says any of it. The links go
//! - from a state to the method of each bean that it runs (`<evaluate expression="clubAction.approve"/>`),
//! - from a state to the flow that it enters,
//! - from the route of a view to its JSP,
//! - from an element of the JSP to the methods that its event leads to.

use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::after_last;
use link_shared::{cut, file_name, pick_by_path_affinity, resolve_view_by_suffix, with_slashes};
use model::{said, CallInfo, ClassInfo, Confidence, FileAnalysis, FileId, FileRef, FunctionInfo, Language, RouteInfo, Str};

/// The function that stands for a whole flow. Its calls are the transitions that every state has.
const FLOW: &str = "<flow>";
/// How many steps an event is followed.
const STEPS: usize = 6;

/// The links of `webflow`.
// port: src/extractors/plugins/springxml/dispatch.ts#WebflowUiBridgeResolver.resolve@cc3876144e57
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let is_flow = |file: &&FileAnalysis| file.functions.of(model).iter().any(|function| run.text(function.name) == FLOW);
    let flows: Vec<&FileAnalysis> = cx.files_of(Language::Springxml).filter(is_flow).collect();
    if flows.is_empty() {
        return Ok(Vec::new());
    }
    let mut by_id = NumberMap::default();
    for flow in &flows {
        by_id.insert(flow_id_of(run, flow.file_path), flow.file_path);
    }
    let jsps = cx.files_of(Language::Jsp).map(|jsp| jsp.file_path).collect();
    let mut webflow = Webflow { run, beans: Beans::of(cx), by_id, jsps, links: Vec::new(), seen: NumberSet::default() };
    for file in flows {
        let flow = Flow::of(run, file);
        for state in flow.functions {
            webflow.link_state(&flow, state);
        }
        for route in cx.routes_of(file.file_path) {
            webflow.link_view(&flow, route);
        }
    }
    Ok(webflow.links)
}

/// The file's name without its ending. Dots belong to it: `league.wf.club.xml` is `league.wf.club`.
// port: src/extractors/plugins/springxml/index.ts#flowIdOf@c1b1e0f2d893
fn flow_id_of(run: &Run, file: FileId) -> Text {
    run.texts.keep(cut(file_name(&with_slashes(run.path(file))), js_regex!(r"\.xml$", "i")))
}

/// A flow with its states by their names. The last one counts where two have the same.
struct Flow<'m> {
    file: FileId,
    functions: &'m [FunctionInfo],
    states: NumberMap<Str, &'m FunctionInfo>,
    /// What the flow says for every state.
    transitions: &'m [CallInfo],
}

impl<'m> Flow<'m> {
    fn of(run: &Run<'m>, file: &'m FileAnalysis) -> Self {
        let functions = file.functions.of(run.model());
        let whole = functions.iter().rfind(|function| run.text(function.name) == FLOW);
        let mut states = NumberMap::default();
        for state in functions {
            states.insert(state.name, state);
        }
        Flow { file: file.file_path, functions, states, transitions: whole.map_or(&[], |whole| whole.calls.of(run.model())) }
    }
}

/// What a call of a state means.
enum Step<'m> {
    /// The event of a transition. The call's target is the state that it leads to.
    On(&'m str),
    /// The flow that is entered.
    Subflow(&'m str),
    /// A method of a bean.
    Evaluate,
}

fn step_of<'m>(run: &Run<'m>, call: &CallInfo) -> Step<'m> {
    let name = run.text(call.name);
    match (name.strip_prefix("on:"), name.strip_prefix("subflow:")) {
        (Some(event), _) => Step::On(event),
        (_, Some(flow)) => Step::Subflow(flow),
        _ => Step::Evaluate,
    }
}

struct Webflow<'r, 'm> {
    run: &'r Run<'m>,
    beans: Beans<'r, 'm>,
    /// The flows by their ids, the last of a name.
    by_id: NumberMap<Text, FileId>,
    jsps: Vec<FileId>,
    links: Vec<DispatchLink>,
    seen: NumberSet<(Spot, FileId, Text, Text)>,
}

impl<'m> Webflow<'_, 'm> {
    fn add(&mut self, source: Spot, call_name: Text, target: Spot) {
        if self.seen.insert((source, target.file, target.symbol, call_name)) {
            self.links.push(DispatchLink::between(source, call_name, target, Confidence::Inferred));
        }
    }

    /// The methods that a state runs, then the flows that it enters.
    fn link_state(&mut self, flow: &Flow<'m>, state: &'m FunctionInfo) {
        let run = self.run;
        let calls = state.calls.of(run.model());
        let source = |call: &CallInfo| Spot { file: flow.file, symbol: state.name.into(), line: call.line };
        for call in calls.iter().filter(|call| matches!(step_of(run, call), Step::Evaluate)) {
            if let Some(method) = self.beans.method(run.text(call.name), flow.file) {
                self.add(source(call), call.name.into(), method);
            }
        }
        for call in calls {
            let Step::Subflow(id) = step_of(run, call) else { continue };
            if let Some(file) = run.texts.find(id).and_then(|id| self.by_id.get(&id)).copied() {
                self.add(source(call), call.name.into(), Spot { file, symbol: run.texts.keep(FLOW), line: 1 });
            }
        }
    }

    /// The JSP of a view, and what each of its elements with an event runs there.
    fn link_view(&mut self, flow: &Flow<'m>, route: &'m RouteInfo) {
        let (run, model) = (self.run, self.run.model());
        let Some(jsp) = self.view_of(route, flow.file) else { return };
        let component = run.texts.keep("<component>");
        let source = Spot { file: flow.file, symbol: run.texts.keep(&format!("route:USE {}", run.text(route.path))), line: route.line };
        self.add(source, route.handler.unwrap_or(route.path).into(), Spot { file: jsp, symbol: component, line: 1 });
        // The route has the line of its state and not the name.
        let Some(state) = flow.functions.iter().find(|state| state.line == route.line && run.text(state.name) != FLOW) else { return };
        for element in run.analysis(jsp).interactive_elements.of(model) {
            let Some(event) = element.handler.and_then(said) else { continue };
            for evaluated in chase_event(run, run.text(event), state, flow) {
                if let Some(method) = self.beans.method(run.text(evaluated), flow.file) {
                    self.add(Spot { file: jsp, symbol: component, line: element.line }, event.into(), method);
                }
            }
        }
    }

    // port: src/extractors/plugins/springxml/dispatch.ts#resolveView@9bdf66939d54
    fn view_of(&self, route: &RouteInfo, flow: FileId) -> Option<FileId> {
        let view = match route.component_path.flatten()? {
            FileRef::File(file) => self.run.path(file),
            FileRef::Path(path) => self.run.text(said(path)?),
        };
        resolve_view_by_suffix(view, &self.jsps, flow, self.run)
    }
}

/// What an event of an element runs, by the names of the calls: the transitions for it of the state itself, and without one
/// those of the flow, lead to states whose calls it runs, and those lead on by any of their events. A view or an end is the
/// next screen: what it runs when it is entered belongs to the event, what comes after does not.
// port: src/extractors/plugins/springxml/dispatch.ts#chaseEvent@8fe3604cc1a8
fn chase_event(run: &Run, event: &str, from: &FunctionInfo, flow: &Flow) -> Vec<Str> {
    let model = run.model();
    let transitions = |calls: &[CallInfo]| -> Vec<Option<Str>> {
        calls.iter().filter(|call| matches!(step_of(run, call), Step::On(on) if on == event)).map(|call| call.target).collect()
    };
    let own = transitions(from.calls.of(model));
    let transitions = if own.is_empty() { transitions(flow.transitions) } else { own };
    let mut frontier: Vec<Str> = transitions.into_iter().flatten().filter_map(said).collect();
    let (mut found, mut visited) = (Vec::new(), vec![from.name]);
    for _ in 0..STEPS {
        let mut next = Vec::new();
        for id in frontier {
            if visited.contains(&id) {
                continue;
            }
            visited.push(id);
            let Some(state) = flow.states.get(&id) else { continue };
            let is_screen =
                state.markers(model).and_then(|markers| markers.of(model).first()).is_some_and(|kind| matches!(run.text(*kind), "view-state" | "end-state"));
            for call in state.calls.of(model) {
                match step_of(run, call) {
                    Step::Evaluate if !found.contains(&call.name) => found.push(call.name),
                    Step::On(_) if !is_screen => next.extend(call.target.and_then(said)),
                    _ => {}
                }
            }
        }
        frontier = next;
    }
    found
}

/// The beans that the XML files declare, and the Java classes that they are made of.
struct Beans<'r, 'm> {
    run: &'r Run<'m>,
    /// The full name of a bean's class by the id of the bean, from the last file that has one.
    classes: NumberMap<Text, Str>,
    java: NumberMap<Text, Vec<(FileId, &'m ClassInfo)>>,
}

impl<'r, 'm> Beans<'r, 'm> {
    fn of(cx: &DispatchCx<'r, 'm>) -> Self {
        let (run, model) = (cx.run, cx.run.model());
        let mut classes = NumberMap::default();
        for bean in cx.files_of(Language::Springxml).filter_map(|file| file.string_constants(model)).flat_map(|beans| beans.rows(model)) {
            classes.insert(Text::from(bean.key), bean.value);
        }
        let mut java: NumberMap<Text, Vec<(FileId, &ClassInfo)>> = NumberMap::default();
        for file in cx.files_of(Language::Java) {
            for class in file.classes.of(model) {
                java.entry(run.class_name(class)).or_default().push((file.file_path, class));
            }
        }
        Beans { run, classes, java }
    }

    /// The method that `bean.method` names: of the class at the path that the full name says, else of the one of that name
    /// whose path is most like that of the flow. A method that the class only inherits from the framework leads to the class.
    fn method(&self, name: &str, from: FileId) -> Option<Spot> {
        let run = self.run;
        let found = js_regex!(r"^([\w$]+)\.([\w$]+)$").exec(name, 0)?;
        let full_name = run.text(said(*self.classes.get(&run.texts.find(found.get(1)?)?)?)?);
        let candidates = self.java.get(&run.texts.find(after_last(full_name, "."))?)?;
        let path = format!("{}.java", full_name.replace('.', "/"));
        let stated = candidates.iter().find(|(file, _)| with_slashes(run.path(*file)).ends_with(&path)).copied();
        let (file, class) = stated.or_else(|| pick_by_path_affinity(candidates, |(file, _)| run.path(file), run.path(from)))?;
        let method = class.methods.of(run.model()).iter().find(|method| Some(run.text(method.name)) == found.get(2));
        Some(match method {
            Some(method) => Spot { file, symbol: run.texts.member(run.class_name(class), method.name), line: method.line },
            None => Spot { file, symbol: run.class_name(class), line: class.line },
        })
    }
}
