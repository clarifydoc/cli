//! Whether anything of the project is declared under the last part of a name.

use super::{dotted_leaf, NameShape, HAS_ANGLE, LEAF_STOPS, NOTHING_DECLARED};
use crate::{Cx, Res, SymbolIndex};
use link_api::{Run, Text};
use lookup::LookupSet;
use model::{says, CallInfo, CallInfoKind, FunctionInfo, Language, List, Str};
use std::borrow::Cow;

/// `memos.declaredLeaves`: whether anything of the project is declared under the last part of a name. A bit for each text
/// of the facts, and the names in lower case that are none of those: a text that the run makes has no bit, whenever it
/// was made.
#[derive(Default)]
pub struct DeclaredLeaves {
    pub(crate) bits: Vec<u64>,
    pub(crate) lowered: LookupSet<Box<str>>,
}

/// `CTOR_NAMES`.
const CTOR_NAMES: [&str; 5] = ["constructor", "__init__", "__construct", "New", "new"];

fn lower_case(text: &str) -> Cow<'_, str> {
    if text.is_ascii() && !text.bytes().any(|byte| byte.is_ascii_uppercase()) {
        Cow::Borrowed(text)
    } else {
        Cow::Owned(text.to_lowercase())
    }
}

impl DeclaredLeaves {
    fn add(&mut self, run: &Run, lower: &str) {
        match run.model().strings.find(lower) {
            Some(known) => self.bits[known.index() / 64] |= 1 << (known.index() % 64),
            None => {
                self.lowered.insert(lower.into());
            }
        }
    }

    /// Whether the name, in lower case, is one of them.
    pub(crate) fn has(&self, run: &Run, name: &str) -> bool {
        let lower = lower_case(name);
        match run.model().strings.find(&lower) {
            Some(known) => self.bits[known.index() / 64] >> (known.index() % 64) & 1 == 1,
            None => self.lowered.contains(&*lower),
        }
    }
}

/// The names as TypeScript goes through them; one can come again.
fn each_declared_name(run: &Run, symbols: &SymbolIndex, mut add: impl FnMut(Text)) {
    let model = run.model();
    for ((_, key), made) in symbols.definitions.own.rows() {
        add(*key);
        add(symbols.made[*made as usize].0.name);
    }
    let mut asked = [false; Language::ALL.len()];
    for file in run.files() {
        file.imports.of(model).iter().for_each(|import| run.specifiers(import).iter().for_each(&mut add));
        file.classes.of(model).iter().for_each(|class| add(run.class_name(class)));
        let mut add = |name: Str| add(name.into());
        let functions = |functions: List<FunctionInfo>, add: &mut dyn FnMut(Str)| {
            for function in functions.of(model) {
                add(function.name);
                function.returned_members(model).unwrap_or_default().of(model).iter().for_each(|member| add(member.key));
            }
        };
        // The names of a language are the same for each of its files.
        if !std::mem::replace(&mut asked[file.language as usize], true) {
            let facts = run.facts_for(file.language);
            let names = facts.into_iter().flat_map(|facts| [facts.constructor_names, facts.constructor_calls]).flatten();
            names.for_each(|names| names.of(model).iter().for_each(|name| add(*name)));
        }
        functions(file.functions, &mut add);
        for alias in file.name_aliases(model).unwrap_or_default().of(model) {
            add(alias.name);
            add(alias.target);
        }
        file.exports.of(model).iter().for_each(|export| add(export.name));
        for import in file.imports.of(model) {
            for alias in import.aliases(model).unwrap_or_default().rows(model) {
                add(alias.key);
                add(alias.value);
            }
        }
        file.module_bindings(model).unwrap_or_default().of(model).iter().for_each(|binding| add(binding.name));
        for class in file.classes.of(model) {
            functions(class.methods, &mut add);
            class.properties.of(model).iter().for_each(|property| add(property.name));
            class.events(model).unwrap_or_default().of(model).iter().for_each(|event| add(*event));
            for mixin in class.mixins(model).unwrap_or_default().of(model) {
                for alias in mixin.aliases.unwrap_or_default().rows(model) {
                    add(alias.key);
                    add(alias.value);
                }
            }
        }
    }
}

// port: src/core/symbol-linker.ts#declaredLeafNames@167d25d566fe
pub fn declared_leaf_names(run: &Run, symbols: &SymbolIndex) -> DeclaredLeaves {
    let words = run.model().strings.len().div_ceil(64);
    let mut names = DeclaredLeaves { bits: vec![0; words], lowered: LookupSet::new() };
    for name in CTOR_NAMES {
        names.add(run, &lower_case(name));
    }
    // By the number of a text, made ones too. The same name comes back for every class that declares it.
    let mut written = vec![0u64; words];
    each_declared_name(run, symbols, |name| {
        let (word, bit) = (name.index() / 64, 1 << (name.index() % 64));
        if word >= written.len() {
            written.resize(word + 1, 0);
        }
        if name == Text::EMPTY || written[word] & bit != 0 {
            return;
        }
        written[word] |= bit;
        let lower = lower_case(run.texts.get(name));
        names.add(run, &lower);
        if lower.contains(['.', ':', '\\', '/', '#']) {
            lower.split(['.', ':', '\\', '/', '#']).filter(|part| !part.is_empty()).for_each(|part| names.add(run, part));
        }
    });
    names
}

impl<'m> Cx<'_, 'm> {
    /// Whether the call is a dotted one whose last name is declared nowhere, so that no rule has a definition for it.
    // port: src/core/symbol-linker.ts#namesNothingDeclared@57f4a6d8b225
    pub(crate) fn names_nothing_declared(self, call: &CallInfo, shape: NameShape) -> Res<bool> {
        let model = self.run.model();
        if call.kind != CallInfoKind::Internal || call.module_member.is_some() {
            return Ok(false);
        }
        if call.passed(model).is_some() || call.read.is_some() || call.with_subjects(model).is_some() || call.map_member(model).is_some() {
            return Ok(false);
        }
        if call.syntax(model).is_some() || says(call.fallback_name(model)) || says(call.fallback_trait(model)) || call.alternative(model) == Some(true) {
            return Ok(false);
        }
        if says(call.via(model)) || call.construction(model).is_some() || call.bound_locally(model).is_some() {
            return Ok(false);
        }
        never!(shape.is & HAS_ANGLE != 0, 12839);
        if shape.is & LEAF_STOPS != 0 {
            dotted_leaf(self.run.text(call.name))?;
        }
        Ok(shape.is & NOTHING_DECLARED != 0)
    }
}
