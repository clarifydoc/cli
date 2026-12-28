//! What an alias of a type stands for, as far as that is a primitive (`src/core/overload-aliases.ts`): a parameter that is
//! written with one is held against an argument as the primitive is.

use super::super::Picking;
use crate::basics::names::last_step;
use crate::name_set::NameSet;
use crate::Res;
use link_api::{NumberMap, Run, Text};
use model::{trim, FileId};
use std::cmp::Ordering::{Equal, Greater, Less};

/// How many aliases of aliases are followed.
const MAX_HOPS: usize = 4;

/// The aliases that the files declare.
pub(super) struct Aliases {
    /// The names of all of them, those that a class declares too.
    declared: NameSet,
    /// Those of the files alone, with what each file says that the name is. An alias that a class declares means that only
    /// inside the class, so it stands for nothing here.
    by_name: NumberMap<Text, Vec<(FileId, Text)>>,
}

/// `^[A-Za-z_]\w*$`
fn is_identifier(key: &str) -> bool {
    !key.starts_with(|first: char| first.is_ascii_digit()) && !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

impl Aliases {
    /// None where no file declares one.
    // port: src/core/overload-aliases.ts#buildOverloadAliases@a7e980de47b7
    pub(super) fn of(run: &Run) -> Option<Self> {
        let model = run.model();
        let mut declared: Vec<Text> = Vec::new();
        let mut by_name: NumberMap<Text, Vec<(FileId, Text)>> = NumberMap::default();
        for file in run.files() {
            let Some(aliases) = file.type_aliases(model).filter(|aliases| !aliases.is_empty()) else { continue };
            let classes = ClassRanges::of(file.classes.of(model).iter().map(|class| (class.line, class.end_line)));
            for alias in aliases.of(model) {
                let name = last_step(run.text(alias.name));
                if trim(run.text(alias.r#type)) == name {
                    continue;
                }
                let name = run.texts.keep(name);
                declared.push(name);
                if !classes.hold(alias.line) {
                    by_name.entry(name).or_default().push((file.file_path, Text::from(alias.r#type)));
                }
            }
        }
        (!declared.is_empty()).then(|| Aliases { declared: declared.into_iter().collect(), by_name })
    }

    pub(super) fn declares(&self, run: &Run, name: &str) -> bool {
        self.declared.has_text(&run.texts, name)
    }

    /// What the key stands for in the file, where that is a primitive (`is_value`), else the key itself. The definition of
    /// the file goes before those of the others, and two that disagree name nothing. A class of the name (`is_class`) is no
    /// alias.
    pub(super) fn fold(
        &self,
        run: &Run,
        key: Text,
        file: FileId,
        key_of: impl Fn(Text) -> Res<Text>,
        is_class: impl Fn(Text) -> bool,
        is_value: impl Fn(Text) -> bool,
    ) -> Res<Text> {
        let settle = |reached: Text| if reached != key && is_value(reached) { reached } else { key };
        let (mut at, mut current) = (file, key);
        for _ in 0..MAX_HOPS {
            if !is_identifier(run.texts.get(current)) {
                break;
            }
            let Some(all) = self.by_name.get(&current).filter(|_| !is_class(current)) else { return Ok(settle(current)) };
            let own = || all.iter().filter(|(file, _)| *file == at);
            let pool: Vec<&(FileId, Text)> = if own().next().is_some() { own().collect() } else { all.iter().collect() };
            let (first_file, first) = *pool[0];
            if pool.iter().any(|(_, r#type)| *r#type != first) {
                return Ok(key);
            }
            let next = key_of(first)?;
            if next == current {
                return Ok(key);
            }
            (at, current) = (first_file, next);
        }
        Ok(settle(current))
    }
}

/// The lines of the classes of a file, those that overlap as one.
struct ClassRanges(Vec<(u32, u32)>);

impl ClassRanges {
    // port: src/core/overload-aliases.ts#classRanges@866ebb06dda9
    fn of(classes: impl Iterator<Item = (u32, u32)>) -> Self {
        let mut sorted: Vec<(u32, u32)> = classes.collect();
        sorted.sort_by_key(|(from, _)| *from);
        let mut merged: Vec<(u32, u32)> = Vec::new();
        for (from, to) in sorted {
            match merged.last_mut().filter(|(_, last)| from <= *last) {
                Some((_, last)) => *last = to.max(*last),
                None => merged.push((from, to)),
            }
        }
        ClassRanges(merged)
    }

    fn hold(&self, line: u32) -> bool {
        self.0
            .binary_search_by(|(from, to)| {
                if line < *from {
                    Greater
                } else if line > *to {
                    Less
                } else {
                    Equal
                }
            })
            .is_ok()
    }
}

impl Picking<'_, '_, '_> {
    /// Whether a file declares an alias of the name, in any scope (`aliases?.declares`). It is `false` until the first question
    /// of [`Picking::key_in`] has read the aliases, as in the TypeScript.
    pub(in crate::tail::overloads) fn is_alias(&self, name: &str) -> Res<bool> {
        Ok(self.groups.aliases.get().is_some_and(|aliases| aliases.as_ref().is_some_and(|aliases| aliases.declares(self.cx.run, name))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_in_a_class_or_between_two() {
        let ranges = ClassRanges::of([(20, 30), (1, 9), (4, 12), (12, 13)].into_iter());
        assert_eq!(ranges.0, [(1, 13), (20, 30)]);
        assert_eq!([0, 1, 13, 14, 19, 20, 30, 31].map(|line| ranges.hold(line)), [false, true, true, false, false, true, true, false]);
        assert!(!ClassRanges::of([].into_iter()).hold(1));
    }

    #[test]
    fn a_key_is_a_name_or_more_than_that() {
        assert_eq!(["Club", "_9", "9a", "", "Club*", "a.b"].map(is_identifier), [true, true, false, false, false, false]);
    }
}
