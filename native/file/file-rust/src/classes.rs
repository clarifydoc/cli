//! The types of a file and what the file says they do.
//!
//! The methods of a type stand in the `impl` blocks beside it. Each belongs to the type that its block is for. A block for a
//! type of another file makes a class of its own here, with `is_extension`.

use std::borrow::Cow;

use file_core::docs::one_spaced;
use file_program::{by_place, tell, tell_made, Class, ClassKind, Code, Forms, Function, Layout};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{trim, trim_start};

use crate::class_bodies::{declared, fields_in, methods_in};
use crate::generics::{begins_impl, function_head, head_of, names_of, substituted, Bounds, Impl};
use crate::member_effects::Effects;
use crate::module_privacy::{Item, Privacy};
use crate::params::split_list;
use crate::program::Program;
use crate::state_wrappers::Used;
use crate::type_steps::Stated;
use crate::{element_types, state_wrappers, text};

/// How many lines the attributes above an `impl` can have, and the longest one of them.
const ATTRIBUTES: usize = 12;
const LONGEST_ATTRIBUTE: usize = 8;

/// How many lines can lie between a function and its body.
const LONGEST_HEAD: usize = 10;

/// The declarations of one name.
#[derive(Default)]
struct Declarations {
    first: usize,
    /// The first one that no function has in its body.
    open: Option<usize>,
    /// The others, with the lines of the function around each.
    held: Vec<(usize, (u32, u32))>,
}

impl Declarations {
    /// The one that a block sees: that of the narrowest function around both, and else the one that no function holds.
    ///
    // port: src/extractors/plugins/rust/classes.ts#declarationSeen@6a5f2ead923a
    fn seen(&self, line: u32, end_line: u32) -> usize {
        let around = self.held.iter().filter(|(_, (from, to))| *from <= line && end_line <= *to);
        around.min_by_key(|(_, (from, to))| to - from).map_or(self.open.unwrap_or(self.first), |(at, _)| *at)
    }
}

/// The lines of the narrowest function that has a type in its body.
///
// port: src/core/class-nesting.ts#classHolders@5cad0fc76e94
// port: src/core/class-nesting.ts#narrowerHolder@87471cd4262f
fn holder(class: &Class, functions: &[Function]) -> Option<(u32, u32)> {
    let extents = functions.iter().map(|function| (function.line, function.end_line));
    let holds = |(line, end): &(u32, u32)| *line <= class.line && class.end_line <= *end && (*line < class.line || class.end_line < *end);
    extents.filter(holds).min_by_key(|(line, end)| (end - line, *line))
}

// port: src/extractors/plugins/rust/classes.ts#declarationsByName@36344d37f9d6
fn by_name<'t>(classes: &[Class<'t>], functions: &[Function]) -> LookupMap<Cow<'t, str>, Declarations> {
    let mut all: LookupMap<Cow<str>, Vec<usize>> = LookupMap::new();
    for (at, class) in classes.iter().enumerate() {
        all.entry(class.name.clone()).or_default().push(at);
    }
    let mut out = LookupMap::new();
    for (at, class) in classes.iter().enumerate() {
        let known: &mut Declarations = out.entry(class.name.clone()).or_insert_with(|| Declarations { first: at, ..Declarations::default() });
        let is_alone = all.get(&class.name).is_none_or(|all| all.len() == 1);
        match (!is_alone).then(|| holder(class, functions)).flatten() {
            Some(holder) => known.held.push((at, holder)),
            None => known.open = known.open.or(Some(at)),
        }
    }
    out
}

/// What is known of the file while its functions get the types that it says.
struct Reader<'t, 'r> {
    forms: &'t Forms<'t>,
    plain: &'r Code<'t>,
    privacy: Privacy<'t>,
    stated: Stated<'t>,
    /// What the file's `use` lines name, where it uses a framework that wraps shared state.
    used: Option<&'r Used<'t>>,
}

/// What stands around a function: the bounds and names of its block, and the type of `self`.
#[derive(Clone, Copy)]
struct Around<'t, 'i> {
    bounds: &'i Bounds,
    names: &'i [String],
    own: Option<&'t str>,
}

/// The block that a function stands in.
struct Block<'t> {
    of: Impl,
    own: &'t str,
    is_extension: bool,
    /// The names of the attributes that hand each function out to another language.
    handed_out: Vec<String>,
}

/// Which functions stand in a block.
struct Attached {
    /// A function and the class that it goes to. The functions stay where they are until all of them are read.
    moves: Vec<(usize, usize)>,
    /// For each function whether a block has it.
    is_attached: Vec<bool>,
}

impl<'t> Reader<'t, '_> {
    /// Writes the bounds of type parameters for them, and the type for `Self`, in what a function says of types. Then the
    /// names get their types that only its body tells.
    ///
    // port: src/extractors/plugins/rust/classes.ts#resolveGenerics@d72e07c24efd
    fn resolve(&self, function: &mut Function<'t>, around: Around<'t, '_>) {
        let head = function_head(&head_of(self.forms, function.line as usize - 1).text, &function.name);
        let names = names_of(&head).into_iter();
        let names: Vec<Cow<str>> = around.names.iter().cloned().chain(names.map(str::to_owned)).map(Cow::Owned).collect();
        if !names.is_empty() {
            function.type_parameters = names;
        }
        let own = Bounds::of(&head);
        let write = |of: &mut Cow<'t, str>| {
            if let Some(changed) = substituted(of, &[&own, around.bounds], around.own) {
                *of = changed.into();
            }
        };
        function.params.iter_mut().filter_map(|param| param.of.as_mut()).for_each(write);
        function.locals.iter_mut().map(|local| &mut local.of).for_each(write);
        if function.end_line > function.line {
            element_types::add(function, &self.forms.raw, self.plain, &self.stated, around.own);
        }
        if let Some(used) = self.used {
            state_wrappers::add(function, used);
        }
    }

    /// A function of a block belongs to the trait that the block implements, or is kept to a module.
    ///
    // port: src/extractors/plugins/rust/classes.ts#stateOrigin@7acd35c34443
    // port: src/extractors/plugins/rust/classes.ts#inheritBindingAttributes@6532a83f4d30
    fn read_member(&self, function: &mut Function<'t>, block: &Block<'t>) {
        if let Some(interface) = &block.of.interface {
            function.implements = Some(interface.clone().into());
        } else if !block.is_extension {
            function.restricted_to = self.privacy.scope_of(function.line, &function.name, Item::Function).map(Into::into);
        }
        self.resolve(function, Around { bounds: &block.of.bounds, names: &block.of.names, own: Some(block.own) });
        for name in &block.handed_out {
            if !function.decorators.iter().any(|attribute| before_bracket(attribute) == name) {
                function.decorators.push(name.clone().into());
            }
        }
    }

    // port: src/extractors/plugins/rust/classes.ts#extractRustClasses@c7e22d5de856
    fn read_declaration(&self, class: &mut Class<'t>) {
        let row = class.line as usize - 1;
        class.restricted_to = self.privacy.scope_of(class.line, &class.name, Item::Type).map(Into::into);
        if class.kind == Some(ClassKind::Interface) {
            // What looks like a field is a parameter of a method that is written over lines.
            class.fields.clear();
            return;
        }
        for name in derived(&class.decorators) {
            if !class.implements.iter().any(|known| *known == name) {
                class.implements.push(name.into());
            }
        }
        if class.line == class.end_line && class.fields.is_empty() {
            class.fields = fields_in(self.forms, row);
        }
        let head = head_of(self.forms, row);
        class.is_not_called = head.is_built_by_literal();
        let (bounds, names) = said_by(&head.text);
        for of in class.fields.iter_mut().filter_map(|field| field.of.as_mut()) {
            if let Some(changed) = substituted(of, &[&bounds], None) {
                *of = changed.into();
            }
        }
        class.type_parameters = names.into_iter().map(Into::into).collect();
    }

    fn block(&self, row: usize) -> Option<Block<'t>> {
        let of = Impl::of(&head_of(self.forms, row).text)?;
        let attributes = attributes(self.forms, row);
        // A macro writes a trait of the methods, that every file can import.
        // port: src/extractors/plugins/rust/classes.ts#EXTENSION_ATTRIBUTE@cb6136b63b91
        let is_extension = trim_start(self.forms.raw[row].text).starts_with("pub")
            || attributes.iter().any(|text| js_regex!(r"^(?:\w+::)*(?:ext|extension)(?:\s*\(.*\))?$", "s").test(&**text));
        // port: src/extractors/plugins/rust/classes.ts#BINDING_ATTRIBUTE@f59ef1e5a56e
        let hands_out = |text: &&Cow<str>| js_regex!(r"^(?:wasm_bindgen|uniffi::export)(?:\s*\(.*\))?$", "s").test(&***text);
        let handed_out = attributes.iter().filter(hands_out).map(|text| before_bracket(text).to_owned()).collect();
        Some(Block { own: self.forms.hold(of.of.clone()), of, is_extension, handed_out })
    }

    /// What the types say of their fields, and the functions of what they return.
    fn read_stated(&mut self, classes: &[Class<'t>], functions: &[Function<'t>]) {
        for class in classes {
            let name = self.forms.keep(class.name.clone());
            for field in &class.fields {
                if let Some(of) = field.of.as_ref().filter(|of| !of.is_empty()) {
                    self.stated.fields.insert((name, self.forms.keep(field.name.clone())), self.forms.keep(of.clone()));
                }
            }
        }
        for function in functions.iter() {
            let row = function.line as usize - 1;
            let Some(of) = function.return_type.as_ref().filter(|of| !of.is_empty()) else { continue };
            if js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\b").test(self.forms.raw[row].text) {
                self.stated.results.insert(self.forms.keep(function.name.clone()), self.forms.keep(of.clone()));
            }
        }
    }

    /// Finds the type of each block, and which functions are methods of it. A type of another file gets a class of its own.
    fn attach(&self, classes: &mut Vec<Class<'t>>, functions: &mut [Function<'t>], in_order: &[usize]) -> Attached {
        let owners = by_name(classes, functions);
        let declared = classes.len();
        let mut others: LookupMap<&str, usize> = LookupMap::new();
        let mut moves: Vec<(usize, usize)> = Vec::new();
        let mut is_attached = vec![false; functions.len()];
        for row in 0..self.forms.count() {
            if begins_impl(self.forms.raw[row].text).is_none() {
                continue;
            }
            let Some(block) = self.block(row) else { continue };
            let (line, end) = (row as u32 + 1, self.forms.block_end(row) as u32);
            let owner = owners.get(block.own).map(|all| all.seen(line, end)).or_else(|| others.get(block.own).copied()).unwrap_or_else(|| {
                others.insert(block.own, classes.len());
                let layout = Layout::KindBehindTheEnd;
                classes.push(Class { name: block.own.into(), is_exported: true, is_extension: true, line, end_line: end, layout, ..Class::default() });
                classes.len() - 1
            });
            let class = &mut classes[owner];
            if owner >= declared {
                class.end_line = class.end_line.max(end);
            }
            if let Some(interface) = &block.of.interface {
                if !class.implements.iter().any(|known| known == interface) {
                    class.implements.push(interface.clone().into());
                }
            }
            let first = in_order.partition_point(|at| functions[*at].line < line);
            // A line of a file without a tree gives one function, and a block on one line can have several.
            if end == line {
                let on_line = in_order[first..].iter().take_while(|at| functions[**at].line == line).count();
                let mut split = methods_in(self.forms.raw[row].text, row);
                if split.len() > on_line {
                    in_order[first..first + on_line].iter().for_each(|at| is_attached[*at] = true);
                    split.iter_mut().for_each(|function| self.read_member(function, &block));
                    class.methods.append(&mut split);
                    continue;
                }
            }
            // A function in the body of another one stays where it is.
            let (mut covered, mut last) = (0, 0);
            for &at in &in_order[first..] {
                let function = &mut functions[at];
                if function.line > end {
                    break;
                }
                if function.line < covered || (function.line == covered && function.line != last) || is_attached[at] {
                    continue;
                }
                covered = function.end_line;
                last = function.line;
                is_attached[at] = true;
                self.read_member(function, &block);
                moves.push((at, owner));
            }
        }
        Attached { moves, is_attached }
    }

    /// The functions that stand in no block: free ones, and those of a trait.
    fn read_free(&self, classes: &[Class], functions: &mut [Function<'t>], is_attached: &[bool]) {
        let interfaces = classes.iter().filter(|class| class.kind == Some(ClassKind::Interface));
        let interfaces: Vec<(u32, u32)> = interfaces.map(|class| (class.line, class.end_line)).collect();
        let nothing = Bounds::default();
        for (function, _) in functions.iter_mut().zip(is_attached).filter(|(_, is_attached)| !**is_attached) {
            self.resolve(function, Around { bounds: &nothing, names: &[], own: None });
            // One of a trait is as open as the trait, and one with a name for linkers is everyone's.
            // port: src/extractors/plugins/rust/classes.ts#EXPORTED_SYMBOL@76ea570a50eb
            let is_open = interfaces.iter().any(|(line, end)| *line <= function.line && function.line <= *end)
                || function.decorators.iter().any(|attribute| js_regex!(r"^(?:unsafe\s*\(\s*)?(?:no_mangle|export_name)\b").test(&**attribute));
            if !is_open {
                function.restricted_to = self.privacy.scope_of(function.line, &function.name, Item::Function).map(Into::into);
                function.restricted_late = true;
            }
        }
    }

    /// The functions of a trait that have a body there, and those that a block writes for a trait itself.
    fn read_provided(&self, classes: &mut [Class<'t>], functions: &mut [Function<'t>], moves: &[(usize, usize)]) {
        let is_asked = |class: &Class| class.kind == Some(ClassKind::Interface);
        let of_head = |class: &Class| said_by(&head_of(self.forms, class.line as usize - 1).text);
        let asked: Vec<Option<(Bounds, Vec<String>)>> = classes.iter().map(|class| is_asked(class).then(|| of_head(class))).collect();
        let read = |function: &mut Function<'t>, (bounds, names): &(Bounds, Vec<String>)| {
            self.resolve(function, Around { bounds, names, own: None });
            function.has_default_body = has_body(self.forms, function.line as usize - 1);
        };
        for (class, asked) in classes.iter_mut().zip(&asked) {
            if let Some(asked) = asked {
                class.methods.iter_mut().for_each(|method| read(method, asked));
            }
        }
        for (at, owner) in moves {
            if let Some(asked) = &asked[*owner] {
                // Its own `impl` can name no types where the trait does: `impl dyn Ranked<u8>`.
                functions[*at].type_parameters_late = functions[*at].type_parameters.is_empty();
                read(&mut functions[*at], asked);
            }
        }
    }
}

/// The bounds that a head states, and the names of its type parameters.
fn said_by(head: &str) -> (Bounds, Vec<String>) {
    (Bounds::of(head), names_of(head).into_iter().map(str::to_owned).collect())
}

/// An attribute without what stands in its brackets.
fn before_bracket(attribute: &str) -> &str {
    attribute.find('(').map_or(attribute, |at| model::trim_end(&attribute[..at]))
}

/// The attributes above an `impl`, the nearest one first.
///
// port: src/extractors/plugins/rust/classes.ts#implAttributes@11038cace0be
fn attributes<'t>(forms: &Forms<'t>, row: usize) -> Vec<Cow<'t, str>> {
    fn alone(line: &str) -> Option<&str> {
        js_regex!(r"^\s*#\[(.*)\]\s*$").first_group(line).map(trim)
    }
    let mut out = Vec::new();
    let mut at = row;
    while at > 0 && at + ATTRIBUTES > row {
        at -= 1;
        let line = &forms.raw[at];
        if let Some(text) = alone(line.text) {
            out.push(text.into());
            continue;
        }
        if js_regex!(r"\)\]\s*$").test(line.text) {
            let mut first = at;
            let goes_on = |row: usize| !trim_start(forms.raw[row].text).starts_with("#[") && !forms.raw[row].text.contains([';', '{', '}']);
            while first > 0 && first + LONGEST_ATTRIBUTE > at && goes_on(first) {
                first -= 1;
            }
            if js_regex!(r"^\s*#\[\w[\w:]*\s*\(").test(forms.raw[first].text) {
                let joined = forms.raw[first..=at].iter().map(|line| line.text).collect::<Vec<_>>().join(" ");
                let joined = js_regex!(r",\s*\)\]").replace(&*js_regex!(r"\s+", "g").replace(&*joined, " "), ")]");
                let count = |byte| joined.bytes().filter(|of| *of == byte).count();
                if let Some(text) = alone(&joined).filter(|_| count(b'(') == count(b')')) {
                    out.push(text.to_owned().into());
                    at = first;
                    continue;
                }
            }
        }
        if !line.is_blank() && !line.trimmed_start().starts_with("//") {
            break;
        }
    }
    out
}

/// The traits that the attributes of a type write an `impl` of.
///
// port: src/extractors/plugins/rust/classes.ts#derivedTraits@2b865ccfd022
fn derived(decorators: &[Cow<str>]) -> Vec<String> {
    let mut out = Vec::new();
    for attribute in decorators {
        let Some(list) = js_regex!(r"^derive\s*\(([\s\S]*)\)\s*$").first_group(trim(attribute)) else { continue };
        let names = split_list(list).into_iter().filter_map(|path| trim(path).split("::").last().map(trim));
        out.extend(names.filter(|name| js_regex!(r"^[A-Za-z_]\w*$").test(*name)).map(str::to_owned));
    }
    out
}

/// Whether a function of a trait has a body there.
///
// port: src/extractors/plugins/rust/classes.ts#declaresBody@e102eb566203
fn has_body(forms: &Forms, row: usize) -> bool {
    let mut depth = 0u32;
    for line in forms.raw.iter().skip(row).take(LONGEST_HEAD) {
        for byte in text::before_slashes(line.text).bytes() {
            match byte {
                b'(' | b'[' => depth += 1,
                b')' | b']' => depth = depth.saturating_sub(1),
                b'{' | b';' if depth == 0 => return byte == b'{',
                _ => {}
            }
        }
    }
    false
}

/// Whether a value answers with the methods of what it points to.
///
// port: src/extractors/plugins/rust/classes.ts#forwardsMembers@b90cd1d8b02b
fn forwards(class: &Class) -> bool {
    class.implements.iter().any(|name| js_regex!(r"(?:^|::)Deref(?:Mut)?$").test(trim(name)))
        || class.decorators.iter().any(|attribute| js_regex!(r"\b(?:Deref|Shrinkwrap)").test(&**attribute))
}

/// The types that a macro outside of all functions gets: no line says what it writes for them.
///
// port: src/extractors/plugins/rust/classes.ts#namesGivenToItemMacros@7189df074631
fn given_to_macros<'t>(forms: &Forms<'t>, functions: &[Function], in_order: &[usize]) -> LookupSet<&'t str> {
    let mut out = Vec::new();
    let mut next = in_order.iter().map(|at| &functions[*at]).peekable();
    let mut body_end = 0;
    let mut row = 0;
    while row < forms.count() {
        while let Some(function) = next.next_if(|function| function.line as usize <= row + 1) {
            body_end = body_end.max(function.end_line as usize);
        }
        let line = forms.raw[row].text;
        let first = row;
        row += 1;
        if first < body_end || !line.contains('!') {
            continue;
        }
        let Some(open) = js_regex!(r"^\s*(?:::)?[a-z_][\w:]*!\s*([({[].*)$").exec(line, 0).and_then(|found| found.span(1)) else { continue };
        let start = forms.start_of(first) + open.start;
        let mut depth = 0;
        let mut last = first;
        loop {
            let text = if last == first { &line[open.start..] } else { forms.raw[last].text };
            depth += text.bytes().map(|byte| i32::from(matches!(byte, b'(' | b'[' | b'{')) - i32::from(matches!(byte, b')' | b']' | b'}'))).sum::<i32>();
            if depth <= 0 || last + 1 == forms.count() {
                break;
            }
            last += 1;
        }
        row = last + 1;
        let given = &forms.text[start..forms.start_of(last) + forms.raw[last].text.len()];
        if js_regex!(r"\b(?:static|const|fn)\b").test(given) {
            out.extend(js_regex!(r"\b(?:struct|enum|union)\s+([A-Z]\w*)", "g").match_all(given).filter_map(|found| found.get(1)));
        } else {
            out.extend(js_regex!(r"\b[A-Z]\w*", "g").match_all(given).map(|found| found.as_str()));
        }
    }
    out.into_iter().collect()
}

/// The condition of a `#[cfg(…)]`.
fn condition(decorators: &[Cow<str>]) -> Option<String> {
    let attribute = decorators.iter().find(|attribute| js_regex!(r"^cfg\b").test(&***attribute))?;
    let written = js_regex!(r"^cfg\s*\((.*)\)\s*$", "s").first_group(&**attribute);
    let written = one_spaced(written.unwrap_or_else(|| trim(&attribute["cfg".len()..]))).into_owned();
    (!written.is_empty()).then_some(written)
}

/// The types of a file. The functions that are methods of them move into them.
///
// port: src/extractors/plugins/rust/classes.ts#extractRustClasses@c7e22d5de856
pub fn classes<'t>(forms: &'t Forms<'t>, plain: &Code<'t>, program: &Program<'t>, functions: &mut Vec<Function<'t>>, is_parsed: bool) -> Vec<Class<'t>> {
    let mut reader = Reader { forms, plain, privacy: Privacy::new(forms), stated: Stated::default(), used: program.once.used() };
    let mut classes = declared(forms, program);
    classes.iter_mut().for_each(|class| reader.read_declaration(class));
    reader.read_stated(&classes, functions);

    let mut in_order: Vec<usize> = (0..functions.len()).collect();
    in_order.sort_by_key(|at| functions[*at].line);
    let Attached { moves, is_attached } = reader.attach(&mut classes, functions, &in_order);
    reader.read_free(&classes, functions, &is_attached);

    let effects = Effects::of(&program.once);
    let own = classes.iter_mut().filter(|class| class.kind != Some(ClassKind::Interface)).flat_map(|class| &mut class.methods);
    for function in functions.iter_mut().chain(own) {
        effects.add(function);
        function.built_if = condition(&function.decorators).map(Into::into);
    }
    reader.read_provided(&mut classes, functions, &moves);

    let given = given_to_macros(forms, functions, &in_order);
    for class in &mut classes {
        class.open_members = class.kind != Some(ClassKind::Interface) && (forwards(class) || given.contains(&*class.name));
    }
    move_methods(&mut classes, functions, &moves, is_parsed);
    classes.sort_by_key(|class| class.line);
    classes
}

/// Moves each function into its class. What a tree says of a function is so of the method that was made of its lines.
fn move_methods<'t>(classes: &mut [Class<'t>], functions: &mut Vec<Function<'t>>, moves: &[(usize, usize)], is_parsed: bool) {
    let last = if is_parsed { by_place(functions) } else { LookupMap::new() };
    let mut taken = tell_made(classes, functions, &last);
    if is_parsed && last.len() < functions.len() {
        // Of two with one name on a line the last one counts for both, and the first one is a function as well.
        for (at, owner) in moves {
            let counts = last.get(&(functions[*at].line, functions[*at].name.clone())).copied().unwrap_or(*at);
            taken[counts] = true;
            if counts != *at {
                let function = functions[counts].clone();
                tell(&mut functions[*at], &function);
            }
            classes[*owner].methods.push(functions[*at].clone());
        }
        let mut taken = taken.into_iter();
        functions.retain(|_| !taken.next().unwrap_or_default());
    } else {
        let mut all: Vec<Option<Function>> = std::mem::take(functions).into_iter().map(Some).collect();
        for (at, owner) in moves {
            classes[*owner].methods.extend(all[*at].take());
        }
        functions.extend(all.into_iter().zip(taken).filter_map(|(function, taken)| function.filter(|_| !taken)));
    }
    classes.iter_mut().for_each(|class| class.methods.sort_by_key(|method| method.line));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{with_classes, with_forms};

    fn methods<'a>(class: &'a Class) -> Vec<&'a str> {
        class.methods.iter().map(|method| &*method.name).collect()
    }

    #[test]
    fn a_method_belongs_to_the_type_of_its_block() {
        let text = "pub struct Club {\n    name: String,\n}\n\nimpl Club {\n    pub fn play(&self) {}\n}\n\nimpl fmt::Display for Club {\n    fn fmt(&self) {\n        fn inner() {}\n    }\n}\n\nfn alone() {}\n";
        with_classes(text, |classes, functions| {
            let [club] = classes else { panic!("{} types", classes.len()) };
            assert_eq!((methods(club), club.implements.as_slice()), (vec!["play", "fmt"], &["fmt::Display".into()][..]));
            assert_eq!((club.methods[0].implements.as_deref(), club.methods[1].implements.as_deref()), (None, Some("fmt::Display")));
            assert_eq!(functions.iter().map(|function| &*function.name).collect::<Vec<_>>(), ["inner", "alone"]);
        });
    }

    #[test]
    fn a_trait_has_no_fields() {
        let text = "trait Shop {\n    fn sell(\n        &self,\n        kit: &Kit,\n    ) -> bool;\n}\nstruct Kit {\n    size: u8,\n}\n";
        with_classes(text, |classes, _| {
            let fields = |class: &Class| class.fields.iter().map(|field| field.name.to_string()).collect::<Vec<_>>();
            assert_eq!(classes.iter().map(fields).collect::<Vec<_>>(), [vec![], vec!["size".to_owned()]]);
        });
    }

    #[test]
    fn of_two_with_one_name_on_a_line_the_last_one_counts() {
        let function = |name: &'static str, end_line| Function { name: name.into(), line: 1, end_line, ..Function::default() };
        let mut functions = vec![function("sign", 2), function("sign", 3), function("rest", 4)];
        let mut classes = [Class::default()];
        move_methods(&mut classes, &mut functions, &[(0, 0), (2, 0)], true);
        let read =
            |functions: &[Function]| functions.iter().map(|function| (function.name.to_string(), function.end_line, function.flow_last)).collect::<Vec<_>>();
        assert_eq!(read(&classes[0].methods), [("sign".into(), 3, true), ("rest".into(), 4, false)]);
        assert_eq!(read(&functions), [("sign".into(), 3, true)]);
    }

    #[test]
    fn a_block_for_a_type_of_another_file_makes_a_class() {
        let text = "impl Garage {\n    fn open(&self) {}\n}\n\nimpl Garage {\n    fn close(&self) {}\n}\n";
        with_classes(text, |classes, functions| {
            let [garage] = classes else { panic!("{} types", classes.len()) };
            assert!(garage.is_extension && functions.is_empty());
            assert_eq!((methods(garage), garage.line, garage.end_line), (vec!["open", "close"], 1, 7));
        });
    }

    #[test]
    fn a_block_belongs_to_the_type_that_it_sees() {
        let text = "struct Club {\n    name: String,\n}\n\nfn first() {\n    struct Club {\n        id: u8,\n    }\n    impl Club {\n        fn inner(&self) {}\n    }\n}\n\nimpl Club {\n    fn outer(&self) {}\n}\n";
        with_classes(text, |classes, _| {
            assert_eq!(classes.iter().map(|class| (class.line, methods(class))).collect::<Vec<_>>(), [(1, vec!["outer"]), (6, vec!["inner"])]);
        });
    }

    #[test]
    fn bounds_stand_for_the_names_of_types() {
        let text =
            "impl<T: Scorer> Match<T> {\n    fn play<K>(&self, by: T, kit: K) -> Self where K: Washable {\n        by.go();\n        by.on()\n    }\n}\n";
        with_classes(text, |classes, _| {
            let play = &classes[0].methods[0];
            assert_eq!(
                play.params.iter().map(|param| (&*param.name, param.of.as_deref())).collect::<Vec<_>>(),
                [("by", Some("Scorer")), ("kit", Some("Washable"))]
            );
            assert_eq!(play.type_parameters, ["T", "K"]);
        });
    }

    #[test]
    fn a_derived_trait_is_implemented() {
        let text = "#[derive(Debug, serde::Serialize)]\n#[cfg(feature = \"cup\")]\npub struct Cup<T> {\n    pub winner: T,\n}\n\n#[derive(Deref)]\nstruct Held(Cup);\n";
        with_classes(text, |classes, _| {
            assert_eq!(classes[0].implements, ["Debug", "Serialize"]);
            assert_eq!((classes[0].type_parameters.as_slice(), classes[0].open_members), (&["T".into()][..], false));
            assert!(classes[1].open_members);
        });
    }

    #[test]
    fn a_macro_may_write_methods_for_what_it_is_given() {
        let text = "bitflags! {\n    struct Card: u8 { }\n    const RED = 1;\n}\n\nhand_out!(Referee);\n\nfn play() {\n    told!(Inner);\n}\n";
        with_forms(text, |forms| {
            let functions = [Function::new("play", 8, 10)];
            let given = given_to_macros(forms, &functions, &[0]);
            assert_eq!(["Card", "RED", "Referee", "Inner"].map(|name| given.contains(name)), [true, false, true, false]);
        });
    }

    #[test]
    fn an_attribute_can_go_over_lines() {
        let text = "#[wasm_bindgen]\n// Of the league.\n#[uniffi::export(\n    name = \"Club\",\n)]\nimpl Club {}\n";
        with_forms(text, |forms| assert_eq!(attributes(forms, 5), ["uniffi::export( name = \"Club\")", "wasm_bindgen"]));
    }

    #[test]
    fn a_function_of_a_trait_has_a_body_or_not() {
        let text = "fn a(&self) -> [u8; 2];\nfn b(\n    &self,\n) {}\nfn c() // { no\n;\n";
        with_forms(text, |forms| assert_eq!([0, 1, 4].map(|row| has_body(forms, row)), [false, true, false]));
    }
}
