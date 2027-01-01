//! Who sends on a subject, and who listens.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::index::Index;
use crate::node_utils::{innermost, NamedLines};
use crate::reactive_cells::parts::{in_constructor, injected_locals, member_types, owner_class};
use crate::reactive_cells::subject_listens::{exposed_member, given_members, Exposed};
use crate::reactive_cells::SubjectListener;
use crate::records::{Keyed, Subject, SubjectFlows, SubjectListen, SubjectNext, Text};
use crate::syntax::{fields, kinds, Steps};

/// What each class says of its members' types.
type Types<'t> = Keyed<'t, Keyed<'t, Text<'t>>>;

/// The members that every object of JavaScript has.
const EVERY_OBJECT: [&str; 12] = [
    "constructor",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "__proto__",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

fn is_typed(types: &Types, class: &str, member: &str) -> bool {
    types.get(class).is_some_and(|members| members.get(member).is_some() || EVERY_OBJECT.contains(&member))
}

/// The subjects that a class holds, the streams it shows of others, and the functions that send and listen.
///
// port: src/extractors/plugins/javascript/subject-flows.ts#subjectFlows@59a8f8a67da1
pub fn subject_flows<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Option<SubjectFlows<'t>> {
    let is_any = js_regex!(r"\bInjectable\b|\.pipe\s*\(|\bSubject\b|\bReplaySubject\b|\bBehaviorSubject\b|\bAsyncSubject\b|\.next\s*\(|\.subscribe\s*\(");
    if !is_any.test(index.text) {
        return None;
    }
    let mut types = Types::default();
    for class in classes(index) {
        let members = member_types(index, class);
        if let Some(name) = class.text_of(fields().name).filter(|name| !name.is_empty() && !members.is_empty()) {
            types.set(name, members);
        }
    }
    let (subjects, own) = subjects(index, &types);
    let nexts = nexts(index, &types, &own, functions);
    let listens = listens(index, functions);
    if subjects.is_none() && nexts.is_empty() && listens.is_empty() {
        return None;
    }
    Some(SubjectFlows { subjects, nexts, listens, types: Some(types).filter(|types| !types.is_empty()) })
}

fn classes<'t>(index: &Index<'t>) -> Vec<Node<'t>> {
    let k = kinds();
    index.of_kinds(&[k.class_declaration, k.class, k.abstract_class_declaration])
}

/// The members of the classes that are subjects or show one, and which are subjects. One that shows a member its class does not
/// have is left out.
fn subjects<'t>(index: &Index<'t>, types: &Types<'t>) -> (Option<Vec<Subject<'t>>>, LookupSet<(&'t str, &'t str)>) {
    let (k, f) = (kinds(), fields());
    let mut own: LookupSet<(&str, &str)> = LookupSet::new();
    let mut known: LookupSet<(&str, &str)> = LookupSet::new();
    let mut found: Vec<(&str, &str, Option<Exposed>)> = Vec::new();
    for class in classes(index) {
        let Some(name) = class.text_of(f.name).filter(|name| !name.is_empty()) else { continue };
        for (field, value, in_constructor) in given_members(index, class) {
            let made = value.text_of(f.constructor).filter(|_| value.is(k.new_expression));
            if made.is_some_and(|made| js_regex!(r"^(?:Subject|ReplaySubject|BehaviorSubject|AsyncSubject)$").test(made)) {
                if own.insert((name, field)) {
                    known.insert((name, field));
                    found.push((name, field, None));
                }
                continue;
            }
            let shown = exposed_member(value, in_constructor).filter(|shown| shown.via.is_none_or(|via| is_typed(types, name, via)));
            if shown.is_some() && known.insert((name, field)) {
                found.push((name, field, shown));
            }
        }
    }
    let is_there = |class, shown: &Option<Exposed>| shown.is_none_or(|shown| shown.via.is_some() || known.contains(&(class, shown.observes)));
    let subject = |(class, field, shown): &(&'t str, &'t str, Option<Exposed<'t>>)| Subject {
        class: (*class).into(),
        field: (*field).into(),
        observes: shown.map(|shown| shown.observes.into()),
        via: shown.and_then(|shown| shown.via).filter(|via| !via.is_empty()).map(Into::into),
    };
    let subjects = (!found.is_empty()).then(|| found.iter().filter(|(class, _, shown)| is_there(class, shown)).map(subject).collect());
    (subjects, own)
}

/// Each `next` on a subject of the class itself, or on a member of a service it holds.
fn nexts<'t>(index: &Index<'t>, types: &Types<'t>, own: &LookupSet<(&'t str, &'t str)>, functions: &[NamedLines<'t>]) -> Vec<SubjectNext<'t>> {
    let (k, f) = (kinds(), fields());
    let mut locals: LookupMap<usize, LookupSet<&str>> = LookupMap::new();
    let mut nexts = Vec::new();
    for call in index.of(k.call_expression) {
        let callee = call.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("next"));
        let Some(subject) = callee.and_then(|callee| callee.child_of(f.object, k.member_expression)) else { continue };
        let (Some(field), Some(holder), Some(class)) = (subject.text_of(f.property), subject.child(f.object), owner_class(call)) else { continue };
        let line = index.line(call);
        let function = innermost(functions, line).map(|function| function.name.clone()).filter(|name| !name.is_empty());
        let (Some(name), Some(function)) = (class.text_of(f.name), function) else { continue };
        if name.is_empty() || field.is_empty() {
            continue;
        }
        let via = if holder.is(k.this) {
            None
        } else if holder.is(k.member_expression) && holder.child_of(f.object, k.this).is_some() {
            holder.text_of(f.property)
        } else if holder.is(k.identifier) {
            let mut is_held = || locals.entry(class.index()).or_insert_with(|| injected_locals(index, class)).contains(holder.text());
            if !in_constructor(call) && !is_held() {
                continue;
            }
            Some(holder.text())
        } else {
            continue;
        };
        if via.map_or(own.contains(&(name, field)), |via| is_typed(types, name, via)) {
            nexts.push(SubjectNext { function, class: name.into(), field: field.into(), via: via.map(Into::into), line });
        }
    }
    nexts
}

/// The callbacks on the streams of a service that are functions of their own.
fn listens<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Vec<SubjectListen<'t>> {
    let facts = index.cells();
    let declared: LookupSet<&str> = functions.iter().map(|function| &*function.name).collect();
    let listen = |listener: &SubjectListener<'t>| {
        let function = facts.held.get(&listener.callback.index()).filter(|name| declared.contains(&***name))?.clone();
        let class = listener.class.text_of(fields().name).filter(|name| !name.is_empty())?.into();
        let member = listener.pending_member.map(Into::into);
        Some(SubjectListen { function, class, field: listener.field.into(), via: listener.via.into(), line: index.line(listener.at), member })
    };
    facts.subject_listens.iter().filter_map(listen).collect()
}

#[cfg(test)]
mod tests {
    use file_core::pieces::json;

    use super::*;
    use crate::testkit::with_tree;

    fn lines(name: &str, line: u32, end_line: u32) -> NamedLines<'_> {
        NamedLines { name: name.into(), line, end_line }
    }

    fn flows(text: &str, functions: &[NamedLines<'static>]) -> String {
        with_tree(text, |index| subject_flows(index, functions).map_or_else(String::new, |flows| json(&flows)))
    }

    #[test]
    fn a_service_shows_its_subject_and_sends_on_it() {
        let text = r#"@Injectable()
export class LeagueService {
  private readonly changes = new Subject<Club>();
  readonly changes$ = this.changes.asObservable();
  readonly gone$ = this.missing.asObservable();
  private last: ReplaySubject<Club>;
  constructor(private clubs: ClubService) {
    this.last = new ReplaySubject(1);
    this.news$ = clubs.news$.pipe(share());
  }
  get all$() { return this.clubs.all$; }
  announce(club) {
    this.changes.next(club);
    this.clubs.all$.next(club);
    this.other.all$.next(club);
    this.gone$.next(club);
    this.constructor.all$.next(club);
  }
}
"#;
        let functions = [lines("LeagueService.announce", 12, 18)];
        let want = [
            r#"{"subjects":[{"class":"LeagueService","field":"changes"},{"class":"LeagueService","field":"changes$","observes":"changes"},"#,
            r#"{"class":"LeagueService","field":"last"},{"class":"LeagueService","field":"news$","observes":"news$","via":"clubs"},"#,
            r#"{"class":"LeagueService","field":"all$","observes":"all$","via":"clubs"}],"#,
            r#""nexts":[{"function":"LeagueService.announce","class":"LeagueService","field":"changes","line":13},"#,
            r#"{"function":"LeagueService.announce","class":"LeagueService","field":"all$","via":"clubs","line":14},"#,
            r#"{"function":"LeagueService.announce","class":"LeagueService","field":"all$","via":"constructor","line":17}],"#,
            r#""types":{"LeagueService":{"clubs":"ClubService"}}}"#,
        ];
        assert_eq!(flows(text, &functions), want.concat());
    }

    #[test]
    fn a_component_listens_to_a_service_and_sends_through_a_local() {
        let text = r#"import { ClubService } from "./club.service";
@Component({ selector: "club" })
export class ClubPage {
  private clubs = inject(ClubService);
  start() {
    this.clubs.changes$.pipe(tap(() => this.load())).subscribe((club) => this.show(club));
  }
  stop() {
    const service = inject(ClubService);
    service.changes$.next(null);
    unknown.changes$.next(null);
  }
}
"#;
        let functions = [lines("ClubPage.start", 5, 7), lines("ClubPage.stop", 8, 12), lines("<pipe@6>", 6, 6), lines("<subscribe@6>", 6, 6)];
        let want = [
            r#"{"nexts":[{"function":"ClubPage.stop","class":"ClubPage","field":"changes$","via":"service","line":10}],"#,
            r#""listens":[{"function":"<pipe@6>","class":"ClubPage","field":"changes$","via":"clubs","line":6},"#,
            r#"{"function":"<subscribe@6>","class":"ClubPage","field":"changes$","via":"clubs","line":6}],"#,
            r#""types":{"ClubPage":{"clubs":"ClubService","service":"ClubService"}}}"#,
        ];
        assert_eq!(flows(text, &functions), want.concat());
        assert_eq!(flows("export class Club { list = [1].map(run); }", &[]), "");
    }

    #[test]
    fn a_stream_of_a_member_that_is_not_there_leaves_an_empty_list() {
        assert_eq!(flows("class Club { all$ = this.rows$.pipe(share()); }", &[]), r#"{"subjects":[]}"#);
    }

    #[test]
    fn a_member_can_have_any_name() {
        let shown = flows("class Club { __proto__: Cup; news = new Subject(); }", &[]);
        assert!(shown.contains(r#""types":{"Club":{"__proto__":"Cup"}}"#), "{shown}");
    }
}
