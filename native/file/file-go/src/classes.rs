//! The methods of a file stand with their types, and every function has what its body says of the names in it.

use std::borrow::Cow;
use std::cell::OnceCell;

use file_program::{is_called, uses, Body, Class, ClassKind, Function, Local};
use js_regex::js_regex;
use lookup::LookupMap;
use model::{cut, is_name, Ordered};

use crate::element_types::{add_expression_calls, Env};
use crate::fields::starts_exported;
use crate::func_vars::{body_column, func_var_params};
use crate::generics::{generic, library_results, names_in, type_parameter, LibraryResult};
use crate::head_paths::name_paths;
use crate::initializer::Constructors;
use crate::literals::Literals;
use crate::locals::{Given, Receiver, Scope};
use crate::member_effects::{add_effects, Known};
use crate::shadows::{type_block_names, type_shadowed, type_switches, LiteralLines};
use crate::signature::{grouped_params, signature};
use crate::syntax::container;
use crate::table_rows::{package_tables, type_row_calls, Tables};
use crate::text::Text;
use crate::{package, types};

/// What a file says that all of its functions see.
struct Around<'e, 't> {
    text: &'e Text<'t>,
    env: Env<'t>,
    library: LookupMap<String, LibraryResult>,
    tables: Tables<'t>,
}

/// The types of a file, and which function is a method of which of them. A type that another file declares has a class for
/// the methods of this one.
///
// port: src/extractors/plugins/go/classes.ts#extractGoClasses@a2e1c594d1be
pub fn classes<'t>(text: &Text<'t>, functions: &mut [Function<'t>]) -> (Vec<Class<'t>>, Vec<(usize, usize)>) {
    let mut classes = types::types(text);
    let own = classes.len();
    let around = Around::of(text, &classes, functions);
    let mut places: LookupMap<&'t str, usize> = LookupMap::new();
    let mut by_name: LookupMap<String, usize> = LookupMap::new();
    for (place, class) in classes.iter().enumerate().filter(|(_, class)| class.kind != Some(ClassKind::Interface)) {
        by_name.entry(class.name.to_string()).or_insert(place);
    }
    let mut moves = Vec::new();
    for (at, function) in functions.iter_mut().enumerate() {
        let Some(receiver) = around.read(function) else { continue };
        let place = *places.entry(receiver.of).or_insert_with(|| {
            by_name.get(receiver.of).copied().unwrap_or_else(|| {
                classes.push(stub(receiver.of, function));
                classes.len() - 1
            })
        });
        if place >= own {
            classes[place].end_line = classes[place].end_line.max(function.end_line);
        }
        moves.push((at, place));
    }
    (classes, moves)
}

// port: src/extractors/plugins/go/classes.ts#newStub@62f423eb9c6a
fn stub<'t>(name: &'t str, first: &Function<'t>) -> Class<'t> {
    Class { name: name.into(), is_exported: starts_exported(name), member_span_only: true, line: first.line, end_line: first.end_line, ..Class::default() }
}

/// The receiver of a method: its name, whether it is a pointer, its type and the type parameters that it names.
struct Head<'t> {
    receiver: Receiver<'t>,
    is_pointer: bool,
    type_parameters: &'t str,
}

fn head_of<'t>(line: &'t str, name: &str) -> Option<Head<'t>> {
    let found = js_regex!(r"^func\s*\(\s*(?:([A-Za-z_]\w*)\s+)?(\*?)\s*([A-Za-z_]\w*)(?:\s*\[([^\]]*)\])?\s*\)\s*([A-Za-z_]\w*)").exec(line, 0)?;
    let of = found.get(3).filter(|_| found.get(5) == Some(name))?;
    Some(Head { receiver: Receiver { name: found.get(1), of }, is_pointer: found.get(2) == Some("*"), type_parameters: found.get(4).unwrap_or_default() })
}

/// The types of the parameters as they are written. A name without one has that of the next.
///
// port: src/extractors/plugins/go/classes.ts#rawParamTypes@286873caf18f
fn written_types<'t>(params: &[Cow<'t, str>]) -> LookupMap<Cow<'t, str>, Cow<'t, str>> {
    let mut all = LookupMap::new();
    let mut pending: Option<Cow<'t, str>> = None;
    for param in params.iter().rev() {
        if let Some(named) = js_regex!(r"^([A-Za-z_]\w*)\s+(\S.*)$").exec(&**param, 0) {
            let (name, of) = (cut(param, named.span(1).unwrap_or(0..0)), cut(param, named.span(2).unwrap_or(0..0)));
            let of = of.strip_prefix("...").map(|rest| ["[]", rest].concat().into()).unwrap_or(of);
            all.insert(name, of.clone());
            pending = Some(of);
        } else if let Some(of) = pending.as_ref().filter(|_| is_name(param)) {
            all.insert(param.clone(), of.clone());
        } else {
            pending = None;
        }
    }
    all
}

/// The functions of the file with the types that they give. A result that is a type parameter is another type for each call.
///
// port: src/extractors/plugins/go/classes.ts#sameFileConstructors@a31406ca1d8d
fn constructors<'t>(text: &Text<'t>, functions: &[Function<'t>]) -> Constructors<'t> {
    let mut all = Constructors::new();
    for function in functions {
        let signature = signature(text, function.line as usize - 1, Some(&function.name));
        let Some(signature) = signature.filter(|signature| !signature.is_method && signature.name == function.name && !signature.results.is_empty()) else {
            continue;
        };
        let of = |result: &Cow<'t, str>| type_parameter(result, &signature.type_params).is_none().then(|| result.clone());
        all.insert(function.name.clone(), signature.results.iter().map(of).collect());
    }
    all
}

/// Marks the calls of names that the body binds: such a call runs the value, never the package's function of the name.
/// `pool := pool()` calls that function, for the new name begins behind the statement.
fn mark_bound<'t>(function: &mut Function<'t>, body: &Body<'t>, bound: &Ordered<&'t str, ()>) {
    let assignments = OnceCell::new();
    let gives_itself = |name: &str| {
        let assignments = assignments.get_or_init(|| body.raw.iter().filter_map(|line| assignment(line)).collect::<Vec<_>>());
        assignments.iter().any(|(names, value)| is_called(value, name) && uses(names, name).next().is_some())
    };
    for call in function.calls.list.iter_mut() {
        if !call.facts().is_passed && !call.name.contains('.') && bound.contains(&call.name) && !gives_itself(&call.name) {
            call.facts_mut().bound_locally = true;
        }
    }
}

fn assignment(line: &str) -> Option<(&str, &str)> {
    let found = js_regex!(r"^(.*?)(?::=|(?<![=!<>:])=(?!=))(.*)$").exec(line, 0).filter(|_| line.contains('='))?;
    found.get(1).zip(found.get(2))
}

impl<'e, 't> Around<'e, 't> {
    fn of(text: &'e Text<'t>, classes: &[Class<'t>], functions: &[Function<'t>]) -> Self {
        let mut env = Env { results: constructors(text, functions), ..Env::default() };
        for class in classes {
            for field in &class.fields {
                if let Some(of) = field.of.clone().filter(|of| !of.is_empty()) {
                    env.fields.entry(class.name.clone()).or_default().insert(field.name.clone(), of);
                }
            }
        }
        for variable in package::typed(text, Some(&env.results)) {
            if !variable.of.is_empty() {
                env.variables.insert(variable.name, variable.of);
            }
        }
        Around { text, env, library: library_results(text), tables: package_tables(text) }
    }

    /// Reads what a function says of itself and of the names in it. Gives its receiver where it is a method.
    fn read(&self, function: &mut Function<'t>) -> Option<Receiver<'t>> {
        let text = self.text;
        let row = function.line as usize - 1;
        let line = text.raw(row);
        if !js_regex!(r"^\s*func\b").test(line) {
            function.params = grouped_params(&func_var_params(text.forms, row, &function.name));
        }
        let signature = signature(text, row, Some(&function.name));
        let head = head_of(line, &function.name);
        if let Some(head) = &head {
            function.type_parameters = names_in(&head.type_parameters.into());
            if let Some(signature) = signature.as_ref().filter(|_| !function.type_parameters.is_empty()) {
                function.type_parameters.extend(names_in(&signature.type_params));
            }
            function.pointer_receiver = head.is_pointer;
        }
        let receiver = head.map(|head| head.receiver);
        let receiver_name = receiver.and_then(|receiver| receiver.name);
        let name_end = line.find(&*function.name).map_or(function.name.len() - 1, |at| at + function.name.len());
        let inline = body_column(line, line.floor_char_boundary(name_end));
        let body = text.body(function.line, function.end_line, inline);

        let written = signature.as_ref().map_or_else(LookupMap::new, |signature| written_types(&signature.params));
        let given = Given { env: &self.env, receiver, written, library: &self.library };
        let scope = Scope::read(text, &body, function.params.clone(), given);
        // A name that a function without a name binds too is its parameter there.
        let literals = Literals::read(body.text, body.line);
        let mut literal_lines = LiteralLines::new();
        for (name, differs) in literals.bound() {
            let outer = if receiver_name == Some(name) { receiver.map(|receiver| receiver.of.into()) } else { scope.param_type(name) };
            if scope.declared.contains(name) || outer.is_some_and(|outer| differs(&outer)) {
                literal_lines.insert(name, literals.type_calls(&body.raw, function, name));
            }
        }
        function.generic = generic(signature.as_deref(), &function.params, &scope.given.written);
        function.locals = scope.locals(&body);
        self.type_outer_names(function, &scope, &literal_lines);
        for (name, of) in literals.typed() {
            let is_known =
                receiver_name == Some(name) || scope.declared.contains(name) || scope.is_param(name) || function.locals.iter().any(|local| local.name == name);
            if !is_known {
                function.locals.push(Local { name: name.into(), of, soft: true, ..Local::default() });
            }
        }
        let mut bound = scope.declared.clone();
        literals.names().for_each(|name| bound.set(name, ()));
        function.bound_names = bound.rows().iter().map(|(name, ())| (*name).into()).collect();
        mark_bound(function, &body, &bound);

        add_effects(function, text, &body, &Known { receiver: receiver_name, bound: &bound, variables: &self.env.variables });
        type_block_names(function, text, &scope.declared, receiver_name, &self.env.results, &literal_lines);
        type_switches(function, text);
        add_expression_calls(function, text, &self.env, &|name| scope.type_of(name));
        name_paths(function, text, receiver_name, &scope.declared);
        type_row_calls(function, text, &self.tables, receiver_name);
        receiver
    }

    /// The receiver is a local of its method, and each parameter has its type. Where the body declares such a name anew,
    /// each call of it is told with the type that it sees.
    fn type_outer_names(&self, function: &mut Function<'t>, scope: &Scope<'_, 't>, literal_lines: &LiteralLines<'t>) {
        let shadow =
            |function: &mut Function<'t>, name: &'t str, of: Cow<'t, str>| type_shadowed(function, self.text, name, Some(of), &self.env.results, literal_lines);
        if let Some(Receiver { name: Some(name), of }) = scope.given.receiver.filter(|receiver| receiver.name != Some("_")) {
            let place = function.locals.iter().position(|local| local.name == name);
            if let Some(place) = place {
                function.locals.remove(place);
            }
            if place.is_some() || scope.declared.contains(name) {
                shadow(function, name, of.into());
            } else {
                function.locals.insert(0, Local { name: name.into(), of: of.into(), ..Local::default() });
            }
        }
        for param in &scope.params {
            let Some((name, ())) = scope.declared.rows().iter().find(|(name, ())| *name == param.name && *name != "_") else { continue };
            if let Some(of) = scope.param_type(name).filter(|of| container(of).is_none()) {
                shadow(function, name, of);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{record, with_text};
    use file_program::{move_methods, Call, Draft};

    /// The classes and the functions of a source, whose functions are given with the lines of their ends.
    fn read(source: &str, functions: &[(&'static str, u32, u32)], calls: &[(&'static str, u32)]) -> (Vec<String>, Vec<String>) {
        with_text(source, |text| {
            let of = |(name, line, end_line): &(&'static str, u32, u32)| {
                let mut function = Function::new(*name, *line, *end_line);
                let signature = signature(text, *line as usize - 1, Some(name));
                function.params = signature.map_or_else(Vec::new, |signature| grouped_params(&signature.params));
                calls.iter().filter(|(_, at)| (*line..=*end_line).contains(at)).for_each(|(name, line)| function.calls.push(Call::new(*name, *line, 0)));
                function
            };
            let mut functions: Vec<_> = functions.iter().map(of).collect();
            let (classes, moves) = classes(text, &mut functions);
            let mut draft = Draft { functions, classes, ..Draft::default() };
            move_methods(&mut draft, &moves);
            (draft.classes.iter().map(record).collect(), draft.functions.iter().map(record).collect())
        })
    }

    #[test]
    fn a_method_stands_with_its_type() {
        let source = "func (l *League[C]) Play(a, b *Club) { l.Go() }\ntype Club struct{ name string }\nfunc (c Club) Go() {}\nfunc (Bay) Open() {}\nfunc (l League) End() {}\nfunc Free() {}";
        let (classes, functions) = read(source, &[("Play", 1, 1), ("Go", 3, 3), ("Open", 4, 4), ("End", 5, 5), ("Free", 6, 6)], &[]);
        assert_eq!(functions.len(), 1);
        let has = |place: usize, parts: &[&str]| parts.iter().for_each(|part| assert!(classes[place].contains(part), "{part} in {}", classes[place]));
        has(
            0,
            &[
                "\"name\":\"League\"",
                "\"memberSpanOnly\":true",
                "\"line\":1,\"endLine\":5",
                "\"typeParameterNames\":[\"C\"]",
                "\"pointerReceiver\":true",
                "{\"name\":\"l\",\"type\":\"League\"}",
            ],
        );
        has(1, &["\"name\":\"Club\"", "\"name\":\"Go\""]);
        has(2, &["\"name\":\"Bay\""]);
        assert_eq!(classes.len(), 3);
    }

    #[test]
    fn a_method_has_type_parameters_of_its_own() {
        let source = "func (b *Box[E]) Turn[R any](to []R) R { return to[0] }\nfunc (c *Club) Pick[T any](from []T) T { return from[0] }";
        let (classes, _) = read(source, &[("Turn", 1, 1), ("Pick", 2, 2)], &[]);
        let own = |name: &str| format!("\"generic\":{{\"typeParams\":[\"{name}\"],\"params\":[\"[]{name}\"]}}");
        assert!(classes[0].contains(&format!("{},\"typeParameterNames\":[\"E\",\"R\"],\"pointerReceiver\":true", own("R"))), "{}", classes[0]);
        assert!(classes[1].contains(&format!("{},\"pointerReceiver\":true", own("T"))), "{}", classes[1]);
    }

    #[test]
    fn a_name_that_the_body_binds_is_no_function() {
        let source = "func f(run func(), club *Car) {\n kickoff := func() {}\n kickoff()\n pool := pool()\n pool()\n run()\n { club := &Club{}; club.Go() }\n use(func(ref *Referee) { ref.Call() })\n}";
        let (_, functions) = read(source, &[("f", 1, 9)], &[("kickoff", 3), ("pool", 4), ("run", 6), ("club.Go", 7), ("ref.Call", 8)]);
        let has = |part: &str| assert!(functions[0].contains(part), "{part} in {}", functions[0]);
        has("\"name\":\"kickoff\",\"kind\":\"internal\",\"target\":null,\"line\":3,\"column\":0,\"boundLocally\":true");
        has("\"name\":\"pool\",\"kind\":\"internal\",\"target\":null,\"line\":4,\"column\":0}");
        has("\"receiverType\":\"*Club\"");
        has("\"boundNames\":[\"kickoff\",\"pool\",\"club\",\"ref\"]");
        has("{\"name\":\"ref\",\"type\":\"*Referee\",\"soft\":true}");
    }
}
