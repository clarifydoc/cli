//! Who listens to a stream that an injected service holds.

use crate::shared::node_helpers::first_argument;
use std::rc::Rc;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::parts::{
    callback_of, field_name, fields_of, has_call, import_sources, in_constructor, injected_locals, is_of_framework, member_types, owner_class, pipe_source,
    subscribe_chain, Source,
};
use super::{CellFacts, SubjectListener};
use crate::index::Index;
use crate::records::{Keyed, Text};
use crate::syntax::{fields, kinds, Steps};

/// A member that another one shows, and the service that holds it, if it is not of the class itself.
#[derive(Clone, Copy)]
pub struct Exposed<'t> {
    pub observes: &'t str,
    pub via: Option<&'t str>,
}

/// What a value shows of another member: `this.a`, `this.a.asObservable()`, `this.a.pipe(…)`, or the same of a service.
///
// port: src/extractors/plugins/javascript/subject-listens.ts#exposedMember@76144bb84b19
pub fn exposed_member(value: Node<'_>, in_constructor: bool) -> Option<Exposed<'_>> {
    let (k, f) = (kinds(), fields());
    let mut node = value;
    while node.is(k.call_expression) {
        let callee = node.child_of(f.function, k.member_expression)?;
        node = callee.child(f.object).filter(|_| matches!(callee.text_of(f.property), Some("asObservable" | "pipe")))?;
    }
    let observes = Some(node).filter(|node| node.is(k.member_expression))?.text_of(f.property).filter(|name| !name.is_empty())?;
    let holder = node.child(f.object)?;
    if holder.is(k.this) {
        return Some(Exposed { observes, via: None });
    }
    let via = if holder.is(k.identifier) { in_constructor.then(|| holder.text()) } else { own_member(holder) }?;
    Some(Exposed { observes, via: Some(via) })
}

/// The name in `this.name`.
fn own_member(node: Node<'_>) -> Option<&str> {
    let is_own = node.is(kinds().member_expression) && node.child_of(fields().object, kinds().this).is_some();
    node.text_of(fields().property).filter(|_| is_own)
}

/// The members that a class gives a value: its fields, what its constructor assigns, and the getters with one answer. The
/// second value says whether it stands in the constructor.
pub fn given_members<'t>(index: &Index<'t>, class: Node<'t>) -> Vec<(&'t str, Node<'t>, bool)> {
    let (k, f) = (kinds(), fields());
    let mut members: Vec<_> = fields_of(index, class).filter_map(|field| Some((field_name(field)?, field.child(f.value)?, false))).collect();
    for method in index.below(class, k.method_definition).filter(|method| owner_class(*method) == Some(class)) {
        let Some(name) = method.text_of(f.name) else { continue };
        if name == "constructor" {
            let assigned = index.below(method, k.assignment_expression);
            members.extend(assigned.filter_map(|assignment| Some((own_member(assignment.child(f.left)?)?, assignment.child(f.right)?, true))));
        } else if method.children().any(|child| child.is_word("get")) {
            let mut answers = index.below(method, k.return_statement);
            if let (Some(answer), None) = (answers.next(), answers.next()) {
                members.extend(answer.named_child(0).map(|value| (name, value, false)));
            }
        }
    }
    members.retain(|(name, ..)| !name.is_empty());
    members
}

/// What is known of a class.
struct Class<'t> {
    types: Keyed<'t, Text<'t>>,
    /// The members that show a stream of another member.
    aliases: LookupMap<&'t str, Exposed<'t>>,
    /// The locals of its methods that are injected services.
    locals: LookupSet<&'t str>,
}

impl<'t> Class<'t> {
    // port: src/extractors/plugins/javascript/subject-listens.ts#aliasesOf@fe682f53738c
    fn of(index: &Index<'t>, class: Node<'t>) -> Self {
        let mut aliases = LookupMap::new();
        for (name, value, in_constructor) in given_members(index, class) {
            if let Some(shown) = exposed_member(value, in_constructor).filter(|_| !aliases.contains_key(name)) {
                aliases.insert(name, shown);
            }
        }
        Class { types: member_types(index, class), aliases, locals: injected_locals(index, class) }
    }

    /// The service and its member that a stream begins at.
    fn origin(&self, root: Node<'t>, at: Node<'t>) -> Option<(&'t str, &'t str)> {
        let holder = root.child(fields().object).filter(|_| root.is(kinds().member_expression))?;
        let name = root.text_of(fields().property).filter(|name| !name.is_empty())?;
        if holder.is(kinds().this) {
            let mut shown = self.aliases.get(name)?;
            for _ in 0..5 {
                if shown.via.is_none() {
                    shown = self.aliases.get(shown.observes)?;
                }
            }
            return Some((shown.via?, shown.observes));
        }
        let local = Some(holder.text()).filter(|name| holder.is(kinds().identifier) && (in_constructor(at) || self.locals.contains(*name)));
        Some((own_member(holder).or(local)?, name))
    }
}

struct Listeners<'i, 't> {
    index: &'i Index<'t>,
    sources: LookupMap<&'t str, &'t str>,
    declared: LookupSet<&'t str>,
    classes: LookupMap<usize, Rc<Class<'t>>>,
    found: Vec<SubjectListener<'t>>,
}

impl<'t> Listeners<'_, 't> {
    fn class(&mut self, class: Node<'t>) -> Rc<Class<'t>> {
        self.classes.entry(class.index()).or_insert_with(|| Rc::new(Class::of(self.index, class))).clone()
    }

    /// Adds the callbacks on a stream, if it is one of a service that the project has: one it imports, or one of this file.
    fn listen(&mut self, class: Node<'t>, source: Source<'t>, at: Node<'t>, last: Option<Node<'t>>, pending_member: Option<&'t str>) {
        let known = self.class(class);
        let Some((via, field)) = known.origin(source.root, at) else { return };
        let Some(of) = known.types.get(via) else { return };
        let is_foreign = self.sources.get(&**of).map_or(!self.declared.contains(&**of), |source| is_of_framework(source));
        if !is_foreign {
            let callbacks = source.callbacks.into_iter().map(|callback| (callback, "pipe")).chain(last.map(|last| (last, "subscribe")));
            self.found.extend(callbacks.map(|(callback, hook)| SubjectListener { callback, hook, via, field, at, class, pending_member }));
        }
    }

    /// The callback a subscription is given, if it calls something.
    fn last_callback(call: Node<'t>) -> Option<Node<'t>> {
        callback_of(first_argument(call)).node.filter(|callback| has_call(*callback))
    }

    /// `this.leagueSvc.changes$.pipe(…).subscribe(run)`, and in a constructor `leagueSvc.changes$`.
    ///
    // port: src/extractors/plugins/javascript/reactive-cells.ts#withSubjectListeners@9395bc3f051d
    fn read_services(&mut self) {
        for call in self.index.of(kinds().call_expression) {
            let Some(source) = subscribe_chain(call).filter(|source| source.root.child_of(fields().object, kinds().this).is_none()) else { continue };
            if let Some(class) = owner_class(call) {
                self.listen(class, source, call, Self::last_callback(call), None);
            }
        }
    }

    /// A stream that the class shows as its own (`this.stream$.subscribe(run)`), `toSignal(…)`, which listens as long as the
    /// signal is there, and a member that the template reads with `async`.
    ///
    // port: src/extractors/plugins/javascript/subject-listens.ts#withAngularListeners@74327ebbef59
    fn read_own(&mut self, classes: &[Node<'t>]) {
        let (k, f) = (kinds(), fields());
        let text = self.index.text;
        for call in self.index.of(k.call_expression) {
            let is_signal = call.child_of(f.function, k.identifier).is_some_and(|callee| callee.text() == "toSignal");
            let source = if is_signal {
                first_argument(call).map(|stream| (pipe_source(stream), None))
            } else {
                let source = subscribe_chain(call).filter(|source| own_member(source.root).is_some());
                source.map(|source| (source, Self::last_callback(call)))
            };
            if let Some(((source, last), class)) = source.and_then(|source| Some((source, owner_class(call)?))) {
                self.listen(class, source, call, last, None);
            }
        }
        if !js_regex!(r"\|\s*async\b|\btemplateUrl\b").test(text) {
            return;
        }
        for class in classes {
            let (read, is_external) = async_pipe_members(*class);
            for (name, value, _) in given_members(self.index, *class) {
                if is_external || read.contains(&name) {
                    self.listen(*class, pipe_source(value), value, None, is_external.then_some(name));
                }
            }
        }
    }
}

pub fn add_listeners<'t>(index: &Index<'t>, facts: &mut CellFacts<'t>) {
    let text = index.text;
    let k = kinds();
    let is_own = js_regex!(r"\btoSignal\b|\|\s*async\b|\btemplateUrl\b|\.subscribe\s*\(").test(text);
    if !is_own || !js_regex!(r"\b(?:Injectable|Component|Directive|Pipe|NgModule)\b|\binject\s*\(").test(text) {
        return;
    }
    let classes = index.of_kinds(&[k.class_declaration, k.abstract_class_declaration]);
    let declared = classes.iter().map(|class| class.text_of(fields().name).unwrap_or_default()).collect();
    let mut listeners = Listeners { index, sources: import_sources(index), declared, classes: LookupMap::new(), found: Vec::new() };
    if text.contains(".subscribe(") {
        listeners.read_services();
    }
    listeners.read_own(&classes);
    listeners.found.iter().for_each(|listener| facts.hold(listener.hook, listener.callback));
    facts.subject_listens = listeners.found;
}

/// The members that the template of a class reads with `async`, and whether the template is a file of its own. The template
/// stands in a decorator of the class or of the export around it.
///
// port: src/extractors/plugins/javascript/subject-listens.ts#asyncPipeMembers@03002f31c41b
fn async_pipe_members<'t>(class: Node<'t>) -> (LookupSet<&'t str>, bool) {
    let (k, f) = (kinds(), fields());
    let export = class.parent().filter(|parent| parent.is(k.export_statement));
    let decorators = class.children().chain(export.into_iter().flat_map(Node::children)).filter(|child| child.is(k.decorator));
    let mut read = LookupSet::new();
    let mut is_external = false;
    for pair in decorators.flat_map(Node::and_below).filter(|node| node.is(k.pair)) {
        match pair.text_of(f.key) {
            Some("templateUrl") => is_external = true,
            Some("template") => async_piped_names(pair.text_of(f.value).unwrap_or_default()).for_each(|name| _ = read.insert(name)),
            _ => {}
        }
    }
    (read, is_external)
}

// port: src/extractors/plugins/javascript/subject-listens.ts#asyncPipedNames@a8cae7454a6e
fn async_piped_names(template: &str) -> impl Iterator<Item = &str> {
    js_regex!(r"(?<![\w$.])([\w$]+)\s*\|\s*async\b", "g").match_all(template).filter_map(|read| read.get(1))
}

#[cfg(test)]
mod tests {
    use crate::reactive_cells::shown::{lines, subjects};

    #[test]
    fn a_class_listens_to_its_services() {
        let text = r#"import { ClubService, MatchService, PlainService } from "./services"; import { FarService } from "rxjs/far";
@Component({ selector: "club", template: "<b *ngIf=\"open$ | async\">{{ total$|async }}</b>" })
export class ClubPage {
  open$ = this.clubs.open$.pipe(map((open) => this.show(open)));
  hidden$ = this.clubs.hidden$.pipe(map(() => this.hide()));
  far$ = this.far.rows$.pipe(tap(() => this.run())).subscribe(() => this.run());
  goals = toSignal(this.matches.goals$.pipe(tap(() => this.count())));
  total$: Observable<number>;
  constructor(private clubs: ClubService, private readonly matches: MatchService, plain: PlainService, private far: FarService) {
    this.total$ = clubs.total$.pipe(map(() => 1));
    plain.rows$.subscribe(() => this.run());
    this.matches.start$.subscribe({ next: () => this.start(), error: () => {} });
    this.matches.end$.subscribe(this.stop);
  }
}
"#;
        let functions = [
            lines("<pipe@4>", 4, 4),
            lines("<pipe@5>", 5, 5),
            lines("<pipe@6>", 6, 6),
            lines("<subscribe@6>", 6, 6),
            lines("<pipe@7>", 7, 7),
            lines("ClubPage.constructor", 9, 14),
            lines("<pipe@10>", 10, 10),
            lines("<subscribe@11>", 11, 11),
            lines("<subscribe@12>", 12, 12),
        ];
        let want = [
            r#"{"subjects":[{"class":"ClubPage","field":"open$","observes":"open$","via":"clubs"},"#,
            r#"{"class":"ClubPage","field":"hidden$","observes":"hidden$","via":"clubs"},"#,
            r#"{"class":"ClubPage","field":"total$","observes":"total$","via":"clubs"}],"#,
            r#""listens":[{"function":"<subscribe@11>","class":"ClubPage","field":"rows$","via":"plain","line":11},"#,
            r#"{"function":"<pipe@7>","class":"ClubPage","field":"goals$","via":"matches","line":7},"#,
            r#"{"function":"<pipe@4>","class":"ClubPage","field":"open$","via":"clubs","line":4}],"#,
            r#""types":{"ClubPage":{"clubs":"ClubService","matches":"MatchService","plain":"PlainService","far":"FarService"}}}"#,
        ];
        assert_eq!(subjects(text, &functions), want.concat());
    }

    #[test]
    fn only_the_template_in_another_file_knows_what_is_listened_to() {
        let text = r#"import { ClubService } from "./services";
@Component({ selector: "club", templateUrl: "./club.html" })
export class ClubPage {
  private clubs = inject(ClubService);
  rows$ = this.clubs.rows$.pipe(map((rows) => this.sort(rows)));
}
"#;
        let functions = [lines("<pipe@5>", 5, 5)];
        let want = [
            r#"{"subjects":[{"class":"ClubPage","field":"rows$","observes":"rows$","via":"clubs"}],"#,
            r#""listens":[{"function":"<pipe@5>","class":"ClubPage","field":"rows$","via":"clubs","line":5,"member":"rows$"}],"#,
            r#""types":{"ClubPage":{"clubs":"ClubService"}}}"#,
        ];
        assert_eq!(subjects(text, &functions), want.concat());
    }
}
