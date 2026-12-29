//! The type that the receiver of a call is written with.

use crate::basics::names::before_last_point;
use crate::scopes::block_locals::visible_locals;
use crate::{Cx, Link, Res, TypeRef};
use link_api::{is_said, Text};
use link_shared::written::is_one_word;
use model::{said, FileId, FunctionInfo, Id};

/// The words before a member that mean the caller's own object.
const OWN: [&str; 3] = ["this", "base", "self"];

/// What a call is made on, as far as this rule reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CalledOn<'t> {
    /// A member, a parameter or a local: `store` of `store.save` and of `this.store.save`. It is `this` of `this.save` too.
    Named(&'t str),
    /// Nothing: a bare name.
    Itself,
    /// Something longer or not a name.
    Else,
}

/// `/^(?:(?:this|base|self)\.)?(\w+)\.\w+$/`, else `/^(?:(?:this|base|self)\.)?\w+$/`.
fn called_on(call_name: &str) -> CalledOn<'_> {
    let mut parts = call_name.splitn(4, '.');
    let of = [parts.next(), parts.next(), parts.next(), parts.next()];
    let words = of.iter().flatten().all(|part| is_one_word(part));
    match of {
        _ if !words => CalledOn::Else,
        [Some(_), None, ..] => CalledOn::Itself,
        [Some(member), Some(_), None, _] => CalledOn::Named(member),
        [Some(own), Some(member), Some(_), None] if OWN.contains(&own) => CalledOn::Named(member),
        _ => CalledOn::Else,
    }
}

impl<'m> Cx<'_, 'm> {
    /// The type that the receiver of a call is written with: that of the member, the parameter or the local that it names, or the
    /// class of the caller for a call on itself. `None` where none is stated.
    // port: src/core/symbol-linker.ts#writtenReceiverType@031212578ce8
    pub(in crate::tail) fn written_receiver_type(self, link: &Link) -> Res<Option<Text>> {
        let (run, model) = (self.run, self.run.model());
        let class = run.texts.get(link.source_symbol).rsplit_once('.').map(|(class, _)| class).filter(|class| !class.is_empty());
        let class = class.map(|class| TypeRef { name: run.texts.keep(class), file: link.source_file });
        let declaration = class.and_then(|class| self.class_info(class));
        match called_on(run.texts.get(link.call_name)) {
            CalledOn::Named(member) => {
                let member = run.texts.keep(member);
                let key = self.name_key(run.language_of(link.source_file), member);
                let point = class.filter(|_| declaration.is_some()).and_then(|class| self.member_type_at(class, key));
                let declared = point.map(|point| point.written.unwrap_or(point.type_name));
                if is_said(declared) {
                    return Ok(declared);
                }
                Ok(self.function_around(link.source_file, link.source_symbol, link.source_line).and_then(|function| {
                    let parameter = function.of(model).params.of(model).iter().find(|param| param.name == member).and_then(|param| param.r#type);
                    let local = || visible_locals(model, function, Some(link.source_line)).find(|local| local.name == member).map(|local| local.r#type);
                    parameter.or_else(local).map(Text::from)
                }))
            }
            CalledOn::Else => Ok(None),
            CalledOn::Itself => {
                if let (Some(class), Some(declaration)) = (class, declaration) {
                    let own = link.source_file == link.target_file && before_last_point(run.texts.get(link.target_symbol)) == run.texts.get(class.name);
                    if !own {
                        let letters = declaration.type_parameters(model).unwrap_or_default().of(model);
                        let letters: Vec<&str> = letters.iter().map(|letter| run.text(*letter)).collect();
                        let closed = |name| run.texts.keep(&format!("{}<{}>", run.texts.get(name), letters.join(", ")));
                        return Ok(Some(if letters.is_empty() { class.name } else { closed(class.name) }));
                    }
                }
                // A route served through an inherited handler runs on its owner's instance.
                if !run.texts.get(link.source_symbol).starts_with("route:") {
                    return Ok(None);
                }
                let routes = run.analysis(link.source_file).routes.of(model).iter();
                let mut owned = routes.filter_map(|route| Some((route, said(route.owner)?)));
                Ok(owned.find(|(route, _)| self.route_symbol_name(route) == link.source_symbol).map(|(_, owner)| owner.into()))
            }
        }
    }

    /// Of several functions of the symbol (overloads) the one that holds the line, else the last.
    fn function_around(self, file: FileId, symbol: Text, line: u32) -> Option<Id<FunctionInfo>> {
        let holds = |function: &Id<FunctionInfo>| {
            let function = function.of(self.run.model());
            function.line <= line && line <= function.end_line
        };
        let mut named = self.functions_by_symbol(file, symbol);
        let last = named.clone().next_back();
        named.find(holds).or(last)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, fields, function, functions, list, locals, object, params, typed, typed_with, with_run, Given};

    #[test]
    fn a_call_is_on_what_stands_before_its_last_name() {
        let read = ["store.save", "this.store.save", "this.save", "a.store.save", "self.a.store.save", "save", "store?.save", "", "store."];
        let named = CalledOn::Named;
        let wanted =
            [named("store"), named("store"), named("this")].into_iter().chain([CalledOn::Else; 2]).chain([CalledOn::Itself]).chain([CalledOn::Else; 3]);
        assert!(read.into_iter().map(called_on).eq(wanted));
    }

    /// The type of the receiver of a call `name` that `caller` makes on the line, onto `Garage.park` of the other file.
    fn written(cx: Cx, caller: &str, name: &str, line: u32) -> Option<String> {
        let link = Link {
            source_symbol: cx.name(caller),
            call_name: cx.name(name),
            source_line: line,
            target_file: cx.file_of("src/garage.ts"),
            target_symbol: cx.name("Garage.park"),
            ..Link::blank(cx.file_of("src/club.ts"))
        };
        cx.written_receiver_type(&link).unwrap().map(|written| cx.run.texts.get(written).to_string())
    }

    #[test]
    fn the_overload_around_the_call_says_what_its_names_are() {
        let of_garage = |lines, of: &str| {
            function(
                "wash",
                lines,
                &fields(&[&params(&[typed("bay", of), object(&[r#""name":"car""#])]), &locals(&[typed_with("car", "Car", r#""line":12,"endLine":14"#)])]),
            )
        };
        let club = classes(&[
            class("Club", [1, 40], &[of_garage([2, 9], "Bay<Car>"), of_garage([10, 19], "Bay<Bus>")], ""),
            class("League", [50, 60], &[], r#""typeParameters":["K","V"]"#),
        ]);
        with_run(Given { language: "typescript", files: &[("src/club.ts", &club), ("src/garage.ts", "")], ..Given::default() }, |cx| {
            let at = |caller, name, line| written(cx, caller, name, line);
            assert_eq!(at("Club.wash", "bay.rest", 5).as_deref(), Some("Bay<Car>"));
            assert_eq!(at("Club.wash", "this.bay.rest", 12).as_deref(), Some("Bay<Bus>"));
            assert_eq!(at("Club.wash", "bay.rest", 30).as_deref(), Some("Bay<Bus>"), "the last one, where none holds the line");
            assert_eq!(at("Club.wash", "car.rest", 13).as_deref(), Some("Car"), "a parameter without a type leaves it to the local");
            assert_eq!(at("Club.wash", "car.rest", 16), None, "outside of its block");
            assert_eq!(at("Club.wash", "bay.car.rest", 5), None);
            assert_eq!(at("Club.wash", "rest", 5).as_deref(), Some("Club"));
            assert_eq!(at("League.rank", "rest", 55).as_deref(), Some("League<K, V>"));
            assert_eq!(at("play", "rest", 70), None);
        });
    }

    #[test]
    fn a_call_on_itself_inside_the_class_binds_nothing_and_a_route_is_its_owner_s() {
        let route = |line: u32, more: &str| format!(r#"{{"path":"/cars","httpMethod":"GET","middleware":[],"calls":[],"kind":"api","line":{line},{more}}}"#);
        let files = fields(&[
            &classes(&[class("Garage", [1, 9], &[], r#""typeParameters":["T"]"#)]),
            &list("routes", &[route(3, r#""handler":null"#), route(4, r#""handler":null,"owner":"CarGarage""#)]),
            &functions(&[function("play", [20, 21], "")]),
        ]);
        with_run(Given { language: "typescript", files: &[("src/club.ts", &files), ("src/garage.ts", "")], ..Given::default() }, |cx| {
            let file = cx.file_of("src/club.ts");
            let own = Link { source_symbol: cx.name("Garage.wash"), call_name: cx.name("park"), target_symbol: cx.name("Garage.park"), ..Link::blank(file) };
            assert_eq!(cx.written_receiver_type(&own), Ok(None));
            assert_eq!(written(cx, "Garage.wash", "park", 2).as_deref(), Some("Garage<T>"), "a namesake of another file is another class");
            assert_eq!(written(cx, "route:GET /cars", "list", 3).as_deref(), Some("CarGarage"));
            assert_eq!(written(cx, "route:GET /vans", "list", 3), None);
        });
    }
}
