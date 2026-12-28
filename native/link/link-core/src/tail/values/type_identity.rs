//! What the type arguments of a receiver and of a class say of each other.

use super::requirements::owner_of_member;
use crate::basics::names::is_value_key;
use crate::contracts::class_type_parameters;
use crate::shape::is_plain_name;
use crate::tail::fanouts::requirement::own_params;
use crate::tail::MethodRef;
use crate::visible::packages::project_of;
use crate::{Cx, Link, Res, TypeRef};
use link_api::{NumberSet, Text};
use link_shared::services::bases_of;
use model::{trim, ClassInfo, ClassInfoKind, FileId, ParamInfo};

/// A type argument that says which type it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum TypeIdentity {
    /// A class of the project.
    Class(TypeRef),
    /// The key that every spelling of a value has.
    Value(Text),
}

/// `written.trim().replace(/\?$/, "")`.
fn without_mark(written: &str) -> &str {
    let written = trim(written);
    written.strip_suffix('?').unwrap_or(written)
}

impl<'m> Cx<'_, 'm> {
    /// The type that a type argument names in the file. `None` where it may stand for several or cannot be read: a type
    /// parameter of the file, a wildcard, an array, an alias, a type of a library.
    // port: src/core/symbol-linker.ts#typeArgumentIdentity@250e7df741b5
    fn type_argument_identity(self, file: FileId, written: Text) -> Res<Option<TypeIdentity>> {
        self.caches.tail.values.type_identities.get_or_try((file, written), || {
            let (run, texts) = (self.run, &self.run.texts);
            let written = texts.get(written);
            let Some((head, _)) = self.parse_generic_type(without_mark(written)) else { return Ok(None) };
            let spelled = texts.get(head);
            // The name whole: `Other.Goal` names its owner too, which the last name alone does not tell.
            if !is_plain_name(spelled) || !trim(written).starts_with(spelled) {
                return Ok(None);
            }
            if self.type_parameter_names_of(file).contains(head) || self.is_alias_name(head) {
                return Ok(None);
            }
            let project = project_of(run, file);
            let (name, at) = match self.imported_type_ref(head, file, project)? {
                Some(renamed) => renamed,
                None => (head, self.locate_class(head, file, project)?),
            };
            let class = at.map(|file| TypeRef { name, file });
            if let Some((class, info)) = class.and_then(|class| Some((class, self.class_info(class)?))) {
                return Ok((info.kind != Some(ClassInfoKind::Type)).then_some(TypeIdentity::Class(class)));
            }
            if !self.tables.class_files.of(name).is_empty() {
                return Ok(None);
            }
            let key = run.ask(run.language_of(file)).calls().map_or(Ok(None), |calls| calls.overload_type_key())?;
            let value = key.map_or(spelled.into(), |key| key(spelled));
            Ok(is_value_key(run, &value, &[]).then(|| TypeIdentity::Value(texts.keep(&value))))
        })
    }

    /// Whether two type arguments are two types of which neither stands for the other in any language: not one class, none
    /// above the other, and no interface of which the other has every member (where interfaces are met by shape it is one).
    // port: src/core/symbol-linker.ts#typesApart@fe7b61c2a983
    fn types_apart(self, a: TypeIdentity, b: TypeIdentity) -> Res<bool> {
        let (a, b) = match (a, b) {
            _ if a == b => return Ok(false),
            (TypeIdentity::Class(a), TypeIdentity::Class(b)) => (a, b),
            _ => return Ok(true),
        };
        self.caches.tail.values.types_apart.get_or_try((a, b), || {
            let (above_a, above_b) = (self.types_above(a)?, self.types_above(b)?);
            let (members_a, members_b) = (self.member_names(&above_a), self.member_names(&above_b));
            let is_interface = |class| self.class_info(class).is_some_and(|class| class.kind == Some(ClassInfoKind::Interface));
            let has_all = |all: &NumberSet<Text>, of: &[Text]| of.iter().all(|name| all.contains(name));
            let set = |names: &[Text]| names.iter().copied().collect::<NumberSet<Text>>();
            Ok(!above_a.contains(&b)
                && !above_b.contains(&a)
                && !(is_interface(a) && has_all(&set(&members_b), &members_a))
                && !(is_interface(b) && has_all(&set(&members_a), &members_b)))
        })
    }

    /// The class and all that it is, by the bases of each of its parts.
    fn types_above(self, class: TypeRef) -> Res<Vec<TypeRef>> {
        let Some(id) = self.class_of(class) else { return Ok(Vec::new()) };
        let mut above = Vec::new();
        let mut add = |written: &str| -> Res<()> {
            above.extend(self.closed_ancestors(written, class.file)?.into_iter().map(|(above, _)| above));
            Ok(())
        };
        add(self.run.texts.get(class.name))?;
        for part in self.other_parts(id, class.file) {
            bases_of(part.of(self.run.model()), self.run).try_for_each(&mut add)?;
        }
        Ok(above)
    }

    /// The names of the properties and methods that these classes have.
    fn member_names(self, classes: &[TypeRef]) -> Vec<Text> {
        let model = self.run.model();
        let of = |class: &TypeRef| self.class_info(*class);
        let names = |class: &'m ClassInfo| {
            let properties = class.properties.of(model).iter().map(|property| property.name.into());
            properties.chain(class.methods.of(model).iter().map(|method| method.name.into()))
        };
        classes.iter().filter_map(of).flat_map(names).collect()
    }

    /// What the type that the receiver of a call is written with closes the type parameters of the interface of a requirement
    /// over, in their order. Only where it names that interface itself, so that its arguments are read where they are written.
    /// `None` where nothing tells one.
    // port: src/core/symbol-linker.ts#receiverTypeArguments@d97f75ed9cd5
    pub(super) fn receiver_type_arguments(self, link: &Link, above: TypeRef) -> Res<Option<Vec<Option<TypeIdentity>>>> {
        let run = self.run;
        let Some(interface) = self.class_info(above) else { return Ok(None) };
        let count = class_type_parameters(run, interface).of(run.model()).len();
        if count == 0 {
            return Ok(None);
        }
        let Some(written) = self.written_receiver_type(link)? else { return Ok(None) };
        let Some((name, args)) = self.parse_generic_type(without_mark(run.texts.get(written))) else { return Ok(None) };
        if name != self.plain(interface.name.into()) || args.len() != count {
            return Ok(None);
        }
        let args = args.into_iter().map(|arg| self.type_argument_identity(link.source_file, arg)).collect::<Res<Vec<_>>>()?;
        Ok(args.iter().any(Option::is_some).then_some(args))
    }

    /// Whether the method `body` may run for a receiver that closes the interface of the requirement over `wanted`. Not where
    /// its class states the interface for other types only (`FoulHandler : Handler<Foul>` for a `Handler<Goal>`), nor where it
    /// takes another type where the requirement takes that parameter (`handle(event: Foul)`), which also tells apart the two
    /// methods of a class that states the interface twice. An argument is read from the bases that the class itself writes: one
    /// that it inherits stands in the words of another file and tells nothing.
    // port: src/core/symbol-linker.ts#mayCloseOver@f75dfc8d8f9e
    pub(super) fn may_close_over(self, body: MethodRef, requirement: MethodRef, wanted: &[Option<TypeIdentity>]) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let (interface, class) = (self.class_of(owner_of_member(self, requirement)), self.class_of(owner_of_member(self, body)));
        let Some((interface, class)) = interface.zip(class) else { return Ok(true) };
        let names: Vec<Text> = class_type_parameters(run, interface.of(model)).of(model).iter().map(|name| Text::from(*name)).collect();
        // Whether what the file of the body writes is another type than the receiver has for the parameter of the name.
        let is_other = |name: Option<Text>, written: Option<Text>| -> Res<bool> {
            let place = names.iter().position(|known| Some(*known) == name);
            let Some((want, written)) = place.and_then(|place| *wanted.get(place)?).zip(written.and_then(Text::said)) else { return Ok(false) };
            self.type_argument_identity(body.file, written)?.map_or(Ok(false), |own| self.types_apart(want, own))
        };
        let own_params_of = |method: MethodRef| -> Vec<&'m ParamInfo> {
            let at_line = self.functions_by_symbol(method.file, method.symbol).find(|function| function.of(model).line == method.line);
            at_line.map_or_else(Vec::new, |function| own_params(run, function.of(model)).collect())
        };
        let (asks, takes) = (own_params_of(requirement), own_params_of(body));
        if asks.len() == takes.len() {
            for (asked, taken) in asks.into_iter().zip(takes) {
                let stated = asked.type_parameter(model).map(Text::from);
                let name = stated.or_else(|| run.texts.find(trim(run.text(asked.r#type?))));
                if is_other(name, taken.r#type.map(Text::from))? {
                    return Ok(false);
                }
            }
        }
        let ways = self.type_arguments_over(class, body.file, interface, requirement.file)?;
        if ways.is_empty() {
            return Ok(true);
        }
        let stated: Vec<Text> = bases_of(class.of(model), run).filter_map(|base| self.parse_generic_type(base)).flat_map(|(_, args)| args).collect();
        for way in ways.iter() {
            let mut fits = true;
            for name in &names {
                let argument = way.iter().find(|(of, _)| of == name).map(|(_, argument)| *argument).filter(|argument| stated.contains(argument));
                if is_other(Some(*name), argument)? {
                    fits = false;
                    break;
                }
            }
            if fits {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{
        at, class, classes, fields, function, functions, import, imports, locals, method, params, typed, typed_with, with_run, Given, BY_PATH, PATH_HOOKS,
        TYPE_KEYS,
    };
    use link_api::Hooks;

    fn asked<T>(files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
        with_run(Given::of(&PATH_HOOKS, BY_PATH, files), ask)
    }

    #[test]
    fn a_written_type_stands_without_the_mark_of_a_missing_value() {
        assert_eq!([" Goal? ", "Goal", "Goal??", "?", ""].map(without_mark), ["Goal", "Goal", "Goal?", "", ""]);
    }

    #[test]
    fn a_type_argument_is_a_class_or_the_key_of_a_value() {
        let club = fields(&[
            &classes(&[
                class("Goal", [1, 9], &[], ""),
                class("Shape", [11, 12], &[], r#""kind":"type""#),
                class("Box", [13, 14], &[], r#""typeParameters":["T"]"#),
                class("T", [15, 16], &[], ""),
            ]),
            &imports(&[import("cup.ts", r#""specifiers":["Trophy"],"aliases":{"Prize":"Trophy"}"#)]),
            r#""typeAliases":[{"name":"Score","type":"int"},{"name":"int","type":"long"}]"#,
        ]);
        let cup = classes(&[class("Trophy", [1, 9], &[], ""), class("Hidden", [11, 19], &[], "")]);
        asked(&[("club.ts", &club), ("cup.ts", &cup)], |cx| {
            let of = |written: &str| cx.type_argument_identity(cx.file_of("club.ts"), cx.name(written)).unwrap();
            let is = |path, name| Some(TypeIdentity::Class(at(cx, path, name)));
            assert_eq!([of("Goal"), of(" Goal? "), of("Goal<Foul>")], [is("club.ts", "Goal"); 3]);
            assert_eq!([of("Trophy"), of("Prize")], [is("cup.ts", "Trophy"); 2]);
            assert_eq!([of("Shape"), of("T"), of("Score"), of("Nobody")], [None; 4], "no class, a type parameter, an alias, a library's");
            assert_eq!([of("? extends Goal"), of("*"), of("Other.Goal"), of("")], [None; 4]);
            assert_eq!(of("Goal[]"), is("club.ts", "Goal"), "an array is read as what it holds");
            assert_eq!([of("long"), of("long?")], [Some(TypeIdentity::Value(cx.name("long"))); 2]);
            assert_eq!(of("int"), None, "the name of an alias");
        });
    }

    #[test]
    fn a_value_has_the_key_that_its_language_gives_it() {
        const KEYS: Hooks = Hooks { calls: &TYPE_KEYS, ..Hooks::NONE };
        const LONG: link_api::CallHooks = link_api::CallHooks { overload_type_key: Some(|_| "long".into()), ..TYPE_KEYS };
        const ALWAYS: Hooks = Hooks { calls: &LONG, ..Hooks::NONE };
        let of = |hooks: &'static Hooks, loaded: &str| {
            with_run(Given { hooks, loaded, files: &[("club.go", "")], ..Given::default() }, |cx| {
                match cx.type_argument_identity(cx.file_of("club.go"), cx.name("Integer")).unwrap() {
                    Some(TypeIdentity::Value(key)) => cx.run.texts.get(key).to_owned(),
                    _ => String::new(),
                }
            })
        };
        let has = r#""calls":{"has":{"overloadTypeKey":true}}"#;
        assert_eq!([of(&KEYS, has), of(&ALWAYS, has), of(&Hooks::NONE, "")], ["", "long", ""]);
    }

    #[test]
    fn two_types_are_apart_where_neither_can_stand_for_the_other() {
        let interface = r#""kind":"interface""#;
        let own = classes(&[
            class("Goal", [1, 9], &[method("score", 2), method("time", 3)], ""),
            class("Penalty", [11, 19], &[method("shot", 12)], r#""extends":"Goal""#),
            class("Foul", [21, 29], &[method("card", 22)], ""),
            class("Scored", [31, 39], &[method("score", 32)], interface),
            class("Timed", [41, 49], &[method("time", 42), method("place", 43)], interface),
            class("Kick", [51, 59], &[], r#""properties":[{"name":"score"}]"#),
        ]);
        asked(&[("club.ts", &own)], |cx| {
            let of = |a: &str, b: &str| {
                let [a, b] = [a, b].map(|name| TypeIdentity::Class(at(cx, "club.ts", name)));
                let both = [cx.types_apart(a, b).unwrap(), cx.types_apart(b, a).unwrap()];
                assert_eq!(both[0], both[1]);
                both[0]
            };
            assert!(of("Goal", "Foul") && of("Penalty", "Foul"));
            assert!(!of("Goal", "Goal") && !of("Goal", "Penalty"), "one is the other");
            assert!(!of("Goal", "Scored") && !of("Penalty", "Scored") && !of("Kick", "Scored"), "it has every member of the interface");
            assert!(of("Goal", "Timed") && of("Foul", "Scored"));
            let value = |name: &str| TypeIdentity::Value(cx.name(name));
            let goal = TypeIdentity::Class(at(cx, "club.ts", "Goal"));
            assert_eq!(
                [cx.types_apart(value("int"), value("int")), cx.types_apart(value("int"), value("long")), cx.types_apart(goal, value("int"))],
                [Ok(false), Ok(true), Ok(true)]
            );
        });
    }

    #[test]
    fn what_the_parts_of_a_class_extend_is_above_it() {
        let part = |line: u32, more: &str| class("Goal", [line, line + 1], &[], &fields(&[r#""partial":true"#, more]));
        let club = classes(&[part(1, ""), class("Event", [11, 12], &[], ""), class("Foul", [21, 22], &[], "")]);
        let cup = classes(&[part(1, r#""extends":"Event""#)]);
        with_run(Given { language: "csharp", files: &[("club.cs", &club), ("cup.cs", &cup)], ..Given::default() }, |cx| {
            let of = |name: &str| TypeIdentity::Class(at(cx, "club.cs", name));
            assert_eq!([cx.types_apart(of("Goal"), of("Event")), cx.types_apart(of("Goal"), of("Foul"))], [Ok(false), Ok(true)]);
            assert_eq!(cx.types_above(TypeRef { name: cx.name("Nobody"), file: cx.file_of("club.cs") }), Ok(vec![]));
        });
    }

    #[test]
    fn a_receiver_says_what_it_closes_its_own_interface_over() {
        let club = fields(&[
            &classes(&[
                class("Handler", [1, 9], &[method("handle", 2)], r#""kind":"interface","typeParameters":["K","V"]"#),
                class("Plain", [11, 19], &[method("handle", 12)], r#""kind":"interface""#),
                class("Goal", [21, 29], &[], ""),
            ]),
            &functions(&[function(
                "play",
                [31, 39],
                &locals(&[
                    typed("both", "Handler<Goal, int>?"),
                    typed("half", "Handler<Goal, Nobody>"),
                    typed("none", "Handler<?, Nobody>"),
                    typed("one", "Handler<Goal>"),
                    typed("other", "Other<Goal, int>"),
                    typed("plain", "Plain"),
                ]),
            )]),
        ]);
        asked(&[("club.ts", &club)], |cx| {
            let of = |name: &str, above: &str| {
                let blank = Link { source_symbol: cx.name("play"), source_line: 35, ..Link::blank(cx.file_of("club.ts")) };
                let link = Link { call_name: cx.name(&format!("{name}.handle")), target_symbol: cx.name(&format!("{above}.handle")), ..blank };
                cx.receiver_type_arguments(&link, at(cx, "club.ts", above)).unwrap()
            };
            let goal = Some(TypeIdentity::Class(at(cx, "club.ts", "Goal")));
            assert_eq!(of("both", "Handler"), Some(vec![goal, Some(TypeIdentity::Value(cx.name("int")))]));
            assert_eq!(of("half", "Handler"), Some(vec![goal, None]));
            assert_eq!([of("none", "Handler"), of("one", "Handler"), of("other", "Handler"), of("nobody", "Handler")], [None, None, None, None]);
            assert_eq!([of("plain", "Plain"), of("both", "Nobody")], [None, None]);
        });
    }

    #[test]
    fn a_method_runs_where_its_class_and_its_parameters_leave_the_type() {
        let handle = |line: u32, more: &[String]| function("handle", [line, line], &params(more));
        let of = |name: &str, line: u32, more: &[String], bases: &str| {
            class(name, [line, line + 5], &[handle(line + 1, more)], &format!(r#""implements":[{bases}]"#))
        };
        let event = |of: &str| [typed("event", of)];
        let twice = class("Both", [61, 69], &[handle(62, &event("Goal")), handle(63, &event("Foul"))], r#""implements":["Handler<Goal>","Handler<Foul>"]"#);
        let club = classes(&[
            class(
                "Handler",
                [1, 9],
                &[handle(2, &event(" T ")), handle(3, &[typed_with("event", "T[]", r#""typeParameter":"T""#)])],
                r#""kind":"interface","typeParameters":["T"]"#,
            ),
            of("GoalHandler", 11, &event("Goal"), r#""Handler<Goal>""#),
            of("FoulHandler", 21, &event("any"), r#""Handler<Foul>""#),
            of("Wide", 31, &[typed("event", "Foul"), typed("more", "int")], r#""Handler<Goal>""#),
            of("Open", 41, &event("any"), ""),
            of("Odd", 51, &event("Foul"), ""),
            twice,
            class("Below", [71, 79], &[handle(72, &event("any"))], r#""extends":"FoulHandler""#),
            class("Goal", [81, 82], &[method("score", 81)], ""),
            class("Foul", [83, 84], &[method("card", 83)], ""),
        ]);
        asked(&[("club.ts", &club)], |cx| {
            let member = |symbol: &str, line| MethodRef { file: cx.file_of("club.ts"), symbol: cx.name(symbol), line };
            let goal = [Some(TypeIdentity::Class(at(cx, "club.ts", "Goal")))];
            let of = |class: &str, line| {
                [2, 3].map(|asks| cx.may_close_over(member(&format!("{class}.handle"), line), member("Handler.handle", asks), &goal).unwrap())
            };
            assert_eq!(of("GoalHandler", 12), [true; 2]);
            assert_eq!(of("FoulHandler", 22), [false; 2], "it states the interface for another type");
            assert_eq!(of("Wide", 32), [true; 2], "another number of parameters says nothing");
            assert_eq!(of("Open", 42), [true; 2], "it states nothing");
            assert_eq!(of("Odd", 52), [false; 2], "it takes another type");
            assert_eq!([of("Both", 62), of("Both", 63)], [[true; 2], [false; 2]]);
            assert_eq!(of("Below", 72), [true; 2], "what it inherits is written in another file");
            assert_eq!(of("Nobody", 1), [true; 2]);
            let open = cx.may_close_over(member("FoulHandler.handle", 22), member("Handler.handle", 2), &[None]);
            assert_eq!(open, Ok(true), "the receiver does not say its type");
        });
    }
}
