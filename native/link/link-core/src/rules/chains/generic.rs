//! What a generic function gives, with its type parameters bound by what the call states: the type arguments that it writes,
//! else the types of its arguments.

use super::walk::ELEMENT_STEP;
use crate::basics::names::without_spaces;
use crate::calls::{Receiver, Written};
use crate::classes::plain_symbol;
use crate::tables::Overload;
use crate::{Cx, Literals, Place, Point, Res, Segment, SymbolDef};
use link_api::Text;
use link_shared::written::is_word;
use model::{said, trim, FileId, FunctionInfoGeneric, Id, Language};

/// A type parameter is counted by its place among those of the function.
#[derive(Clone, Copy)]
struct Binding<'t> {
    parameter: usize,
    written: &'t str,
}

/// `/^\[(?:\d+|\.\.\.)?\]/`
fn behind_slice(written: &str) -> Option<&str> {
    let inner = written.strip_prefix('[')?;
    let digits = inner.trim_start_matches(|c: char| c.is_ascii_digit());
    digits.strip_prefix(']').or_else(|| inner.strip_prefix("...]"))
}

/// `/^\*/`
fn behind_pointer(written: &str) -> Option<&str> {
    written.strip_prefix('*')
}

/// `/^(?:<-)?chan(?:<-)?/`
fn behind_channel(written: &str) -> Option<&str> {
    let rest = written.strip_prefix("<-").unwrap_or(written).strip_prefix("chan")?;
    Some(rest.strip_prefix("<-").unwrap_or(rest))
}

/// The key and the value of `map[K]V`.
fn map_parts(written: &str) -> Option<(&str, &str)> {
    let inner = written.strip_prefix("map[")?;
    let mut depth = 1;
    for (at, byte) in inner.bytes().enumerate() {
        match byte {
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some((&inner[..at], &inner[at + 1..])).filter(|(key, value)| !key.is_empty() && !value.is_empty());
                }
            }
            _ => {}
        }
    }
    None
}

/// Binds the type parameters that the type of a parameter names (`T`, `*T`, `[]T`, `map[K]T`, `chan T`) by the type of the
/// argument. Neither has spaces. One that is bound in two ways is a conflict.
// port: src/core/symbol-linker.ts#bindTypeParameters@6460d2c995d4
fn bind_type_parameters<'t>(parameter: &str, argument: &'t str, names: &[&str], bound: &mut Vec<Binding<'t>>, conflicts: &mut Vec<usize>) {
    if let Some(at) = names.iter().position(|name| *name == parameter) {
        match bound.iter().find(|binding| binding.parameter == at) {
            Some(binding) if binding.written != argument => conflicts.push(at),
            Some(_) => {}
            None => bound.push(Binding { parameter: at, written: argument }),
        }
        return;
    }
    for behind in [behind_slice, behind_pointer, behind_channel] {
        if let (Some(parameter), Some(argument)) = (behind(parameter), behind(argument)) {
            return bind_type_parameters(parameter, argument, names, bound, conflicts);
        }
    }
    if let (Some((key, value)), Some((argument_key, argument_value))) = (map_parts(parameter), map_parts(argument)) {
        bind_type_parameters(key, argument_key, names, bound, conflicts);
        bind_type_parameters(value, argument_value, names, bound, conflicts);
    }
}

/// The call of a generic function: where it is written, and what it states.
#[derive(Clone, Copy)]
pub(super) struct GenericCall<'a> {
    pub language: Language,
    /// The file that writes the type arguments and the literals.
    pub caller: FileId,
    /// The file that a type which is spelled there is read in.
    pub read_in: FileId,
    /// The file that declares the function.
    pub callee: FileId,
    /// The function is reached through a receiver or a package, so a class of the project in its result is its own.
    pub qualified: bool,
    pub type_args: Option<&'a [Text]>,
    pub arg_types: Option<&'a [Option<Text>]>,
}

impl<'m> Cx<'_, 'm> {
    /// The value of a `from` that begins with a generic call and goes on (`client.fetch().@element().spec()`). `arg_types` are
    /// those of that first call. With `element` it is an element of what the last step declares. `None` where the call stands
    /// alone, which is asked for elsewhere, and where any step is not declared.
    // port: src/core/symbol-linker.ts#genericHeadChainPoint@6de52d43dbf2
    pub(crate) fn generic_head_chain_point(self, place: Place, from: Text, arg_types: &[Option<Text>], element: bool) -> Res<Option<Point>> {
        let (run, language) = (self.run, self.run.language_of(place.file));
        let Some(chain) = self.chain_of_value(from, language)? else { return Ok(None) };
        // Plain names up to the first call (`fetch()`, `client.fetch()`, `this.client.fetch()`).
        let Some(call) = chain.iter().position(|step| step.call).filter(|call| *call < 3) else { return Ok(None) };
        let (head, mut rest) = chain.split_at(call + 1);
        if rest.is_empty() || head.iter().any(|step| step.ctor) {
            return Ok(None);
        }
        let called = [run.texts.get(self.dotted_path(head)?), "()"].concat();
        let Some(result) = self.generic_result(place, run.texts.keep(&called), None, Some(arg_types))? else { return Ok(None) };
        let receiver = Receiver::none(place.consumer);
        let point = if self.is_element_step(&rest[0]) {
            let Some(held) = self.declared_element_in(run.language_of(result.file), result.text, result.file, None)? else { return Ok(None) };
            let point = self.returned_point(Some(held.text), held.file, receiver, false, None)?;
            let named = rest[0].args.map(|args| trim(run.texts.get(args))).filter(|named| !named.is_empty());
            if let (Some(point), Some(named)) = (point, named) {
                let named = self.receiver_type_name(Some(named), language, false);
                if named.is_none_or(|named| run.texts.get(named) != plain_symbol(run.texts.get(point.type_name))) {
                    return Ok(None);
                }
            }
            rest = &rest[1..];
            point
        } else {
            self.returned_point(Some(result.text), result.file, receiver, false, None)?
        };
        if !element {
            return self.walk_chain(point, rest, false, None, Some(language));
        }
        if rest.is_empty() {
            return Ok(None);
        }
        let of_element = Segment { call: true, ..Segment::named(run.texts.keep(ELEMENT_STEP)) };
        let rest = [rest, &[of_element]].concat();
        self.walk_chain(point, &rest, false, None, Some(language))
    }

    /// The value that a generic call gives. `None` for any other call, and where a type parameter that the result names is not
    /// bound, or bound in two ways.
    // port: src/core/symbol-linker.ts#genericResultPoint@aae457c39d0e
    pub(in crate::rules) fn generic_result_point(
        self,
        place: Place,
        from: Text,
        type_args: Option<&[Text]>,
        arg_types: Option<&[Option<Text>]>,
        awaited: bool,
    ) -> Res<Option<Point>> {
        match self.generic_result(place, from, type_args, arg_types)? {
            Some(result) => self.returned_point(Some(result.text), result.file, Receiver::none(place.consumer), awaited, None),
            None => Ok(None),
        }
    }

    /// The declared result of the generic function that `from` calls, by its bare name or through an import (`squad.Pick()`),
    /// with its type parameters bound, and the file that the text is read in.
    // port: src/core/symbol-linker.ts#genericResult@67a5649127dc
    pub(in crate::rules) fn generic_result(
        self,
        place: Place,
        from: Text,
        type_args: Option<&[Text]>,
        arg_types: Option<&[Option<Text>]>,
    ) -> Res<Option<Written>> {
        let Place { file, symbol, .. } = place;
        let language = self.run.language_of(file);
        let Some(chain) = self.chain_of_value(from, language)? else { return Ok(None) };
        let Some((last, names)) = chain.split_last().filter(|(last, _)| last.call) else { return Ok(None) };
        if names.len() > 2 || names.iter().any(|step| step.call || step.ctor) {
            return Ok(None);
        }
        let called = GenericCall { language, caller: file, read_in: file, callee: file, qualified: !names.is_empty(), type_args, arg_types };
        if called.qualified {
            let Some(link) = self.qualified_function_link(file, symbol, self.dotted_path(&chain)?)? else { return Ok(None) };
            let Some(def) = self.linked_def(&link)? else { return Ok(None) };
            let (name, last) = (self.run.texts.get(def.name), self.run.texts.get(last.name));
            if name.strip_suffix(last).is_none_or(|before| !before.is_empty() && !before.ends_with('.')) {
                return Ok(None);
            }
            return self.generic_of_def(def, GenericCall { callee: link.target_file, ..called });
        }
        let linked = self.linked_head_def(file, symbol, last.name)?;
        if let Some(own) = self.or_in_file(linked, file, last.name)? {
            return self.generic_of_def(own, called);
        }
        let link = match self.imported_function_link(file, symbol, last.name)? {
            Some(link) => Some(link),
            None => self.package_function_link(file, symbol, last.name)?,
        };
        let Some(link) = link else { return Ok(None) };
        match self.linked_def(&link)? {
            Some(def) => self.generic_of_def(def, GenericCall { read_in: link.target_file, ..called }),
            None => Ok(None),
        }
    }

    /// What the definition gives to a call whose literals bind its type parameters (`table.get(Club.class)`).
    pub(super) fn result_by_literals(self, def: SymbolDef, callee: FileId, literals: &Literals) -> Res<Option<Written>> {
        let Literals { file, language, ref types, .. } = *literals;
        let called = GenericCall { language, caller: file, read_in: file, callee, qualified: true, type_args: None, arg_types: Some(types) };
        self.generic_of_def(def, called)
    }

    /// The declared result of the definition with its type parameters bound. Of several overloads those count that take as many
    /// arguments, with a type parameter wherever the call states a type. They have to agree.
    // port: src/core/symbol-linker.ts#genericOfDef@aafabceec2e0
    pub(super) fn generic_of_def(self, def: SymbolDef, call: GenericCall) -> Res<Option<Written>> {
        let rest = self.rest_of(def);
        let Some(overloads) = &rest.overloads else {
            let written = self.written_result(def);
            return match rest.generic.zip(written) {
                Some((generic, written)) => self.with_bound_parameters(generic, written, call),
                None => Ok(None),
            };
        };
        let Some(arg_types) = call.arg_types else { return Ok(None) };
        let model = self.run.model();
        let overloads: Vec<Overload> = overloads.borrow().clone();
        let mut first: Option<Option<Written>> = None;
        let mut agree = true;
        for overload in overloads {
            let Some((generic, returned)) = overload.generic.zip(overload.returned) else { continue };
            let params = generic.of(model).params.of(model);
            let binds_all = || {
                arg_types
                    .iter()
                    .enumerate()
                    .all(|(at, of)| of.and_then(Text::said).is_none() || params.get(at).is_some_and(|param| param.and_then(said).is_some()))
            };
            if usize::try_from(overload.arity) != Ok(arg_types.len()) || !binds_all() {
                continue;
            }
            let result = self.with_bound_parameters(generic, returned, call)?;
            agree &= result.is_some() && *first.get_or_insert(result) == result;
        }
        Ok(first.flatten().filter(|_| agree))
    }

    /// The result as written with every type parameter replaced by what the call binds it to, and the file whose spelling that
    /// is. A text with the spelling of two files is none.
    fn with_bound_parameters(self, generic: Id<FunctionInfoGeneric>, written: Text, call: GenericCall) -> Res<Option<Written>> {
        let (run, model) = (self.run, self.run.model());
        let generic = generic.of(model);
        let names: Vec<&str> = generic.type_params.of(model).iter().map(|name| run.text(*name)).collect();
        let place_of = |name: &str| names.iter().position(|own| *own == name);
        // What each type parameter is bound to, and the file that spells it: the caller's, or the one that declares the named
        // collection which the argument is.
        let mut bound: Vec<Option<(Text, FileId)>> = vec![None; names.len()];
        for (name, argument) in names.iter().zip(call.type_args.unwrap_or_default()) {
            if let Some(at) = place_of(name).filter(|_| !name.is_empty()) {
                bound[at] = Some((*argument, call.caller));
            }
        }
        if bound.iter().any(Option::is_none) {
            let mut conflicts = Vec::new();
            for (param, argument) in generic.params.of(model).iter().zip(call.arg_types.unwrap_or_default()) {
                let Some((param, argument)) = param.and_then(said).zip(argument.and_then(Text::said)) else { continue };
                let param = without_spaces(run.text(param));
                let (mut argument, mut spelled_in) = (argument, call.caller);
                if place_of(&param).is_none() {
                    if let Some(declared) = self.collection_declaration(call.language, run.texts.get(argument), call.caller)? {
                        (argument, spelled_in) = (declared.text, declared.file);
                    }
                }
                let argument = without_spaces(run.texts.get(argument));
                let mut here = Vec::new();
                bind_type_parameters(&param, &argument, &names, &mut here, &mut conflicts);
                for Binding { parameter, written } in here {
                    let binding = (run.texts.keep(written), spelled_in);
                    if *bound[parameter].get_or_insert(binding) != binding {
                        conflicts.push(parameter);
                    }
                }
            }
            for parameter in conflicts {
                bound[parameter] = None;
            }
        }
        let written = run.texts.get(written);
        let (mut result, mut complete, mut foreign) = (String::with_capacity(written.len()), true, false);
        let mut spelled: Vec<FileId> = Vec::new();
        let mut left = written;
        while let Some(from) = left.find(|c: char| c.is_ascii_alphabetic() || c == '_') {
            let (before, word) = left.split_at(from);
            let (word, after) = word.split_at(word.find(|c| !is_word(c)).unwrap_or(word.len()));
            result.push_str(before);
            left = after;
            let Some(parameter) = place_of(word) else {
                foreign |= call.qualified && run.texts.find(word).is_some_and(|word| !self.tables.class_files.of(word).is_empty());
                result.push_str(word);
                continue;
            };
            match bound[parameter].filter(|(argument, _)| *argument != Text::EMPTY) {
                Some((argument, file)) => {
                    result.push_str(run.texts.get(argument));
                    if !spelled.contains(&file) {
                        spelled.push(file);
                    }
                }
                None => complete = false,
            }
        }
        result.push_str(left);
        if !complete {
            return Ok(None);
        }
        let read_as = |file| Some(Written { text: run.texts.keep(&result), file });
        // Only types of the callee's own package are named (`[]*Player`): the text is that of its file.
        if foreign {
            return Ok(if spelled.is_empty() { read_as(call.callee) } else { None });
        }
        Ok(match spelled[..] {
            [file] if result != written => read_as(if file == call.caller { call.read_in } else { file }),
            _ => None,
        })
    }
}
