//! Whether a file shows a class, and whether a name is spelled like one.

use crate::classes::plain_symbol;
use crate::languages::nested_needs_owner;
use crate::name_set::NameSet;
use crate::tables::{bare_class_name, TypeRef};
use crate::type_files::bases::MAX_BASE_DEPTH;
use crate::type_files::inherits::holds_class;
use crate::{Cx, Point, Res};
use js_regex::js_regex;
use link_api::{NumberMap, Text};
use model::FileId;
use std::cmp::Reverse;

/// How many steps up a type in sight shows the types above it.
const SHOWN_ABOVE: usize = 3;

impl<'r> Cx<'r, '_> {
    /// Whether the bare name of the class, which the file of the caller declares, means it at the call: it is a top-level
    /// class, an import or a base brings it in, or the class around it holds the call too.
    // port: src/core/symbol-linker.ts#bareNameReaches@c5f9673d6371
    pub(crate) fn bare_name_reaches(self, file: FileId, type_name: Text) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let plain = run.texts.keep(&plain_symbol(run.texts.get(type_name)));
        if !nested_needs_owner(run, run.language_of(file)) || self.named_bare_from(file, file, plain)? {
            return Ok(true);
        }
        let Some(class) = self.class_info(TypeRef { name: type_name, file }) else { return Ok(true) };
        let around = run.analysis(file).classes.of(model).iter().filter(|outer| holds_class(outer, class));
        let Some(owner) = around.min_by_key(|outer| Reverse(outer.line)) else { return Ok(true) };
        let line = self.caches.calls.call_at.get().filter(|at| at.file == file).map(|at| at.line);
        Ok(line.is_none_or(|line| owner.line <= line && line <= owner.end_line))
    }

    /// Whether the receiver (`clubFixture`) is spelled like the class (`ClubFixture`, `ClubFixtureList`): its words are the last
    /// ones of the class, or there are two at least and the first is the class's. A single word names only a class of that one
    /// word, and no word is a part of another.
    // port: src/core/symbol-linker.ts#namesClass@8f07a4c12339
    pub(crate) fn names_class(self, leaf: Text, receiver: Text) -> Res<bool> {
        let [class, receiver] = [leaf, receiver].map(|name| class_words(self.run.texts.get(name)));
        Ok(match receiver.as_slice() {
            [] => false,
            _ if receiver.len() > class.len() => false,
            [_] => class == receiver,
            [first, ..] => class.ends_with(&receiver) || class.first() == Some(first),
        })
    }

    /// Whether the file shows the class: one of the names in its path is that of a class it declares, imports, builds or names
    /// as a type, or of one that such a class extends. A class of the same directory or package needs no import, so there the
    /// receiver has to end with the class's last word.
    // port: src/core/symbol-linker.ts#classInSight@2374ac2f0241
    pub(crate) fn class_in_sight(self, file: FileId, path: Text, target: FileId, receiver: Text) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let path = run.texts.get(path);
        let package = |file| run.analysis(file).package_name(model).map(|name| run.text(name)).filter(|name| !name.is_empty());
        let beside = self.same_directory(target, file)? || package(file).is_some_and(|own| package(target) == Some(own));
        if beside && class_words(run.texts.get(receiver)).last() == class_words(last_segment(path)).last() {
            return Ok(true);
        }
        let seen = self.classes_in_sight(file);
        Ok(segments(path).any(|name| run.texts.find(name).is_some_and(|name| seen.contains(name))))
    }

    /// The names of the classes that the file shows.
    fn classes_in_sight(self, file: FileId) -> &'r NameSet {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.owners.classes_in_sight.of(file, || {
            let analysis = run.analysis(file);
            let classes = analysis.classes.of(model);
            let mut names: Vec<Text> = classes.iter().map(|class| run.texts.keep(last_segment(run.texts.get(run.class_name(class))))).collect();
            for import in run.imports_of(file) {
                names.extend(run.specifiers(import).iter());
                names.push(run.texts.keep(run.text(import.source).rsplit(['.', '/']).next().unwrap_or("")));
            }
            names.extend(analysis.type_references.unwrap_or_default().of(model).iter().map(|named| Text::from(named.type_name)));
            for written in classes.iter().flat_map(|class| class.properties.of(model)).filter_map(|property| property.r#type) {
                let written = run.text(written);
                if !written.is_empty() {
                    names.push(run.texts.keep(&held_type(written)));
                }
            }
            let methods = classes.iter().flat_map(|class| class.methods.of(model));
            for call in analysis.functions.of(model).iter().chain(methods).flat_map(|function| function.calls.of(model)) {
                let called = before_generics(run.text(call.name));
                let leaf = called.rsplit('.').next().unwrap_or(called);
                if leaf.starts_with(|first: char| first.is_ascii_uppercase()) {
                    names.push(run.texts.keep(leaf));
                }
            }
            self.with_types_above(names)
        })
    }

    /// The names with those that the classes of the names extend or implement, some steps up.
    fn with_types_above(self, mut names: Vec<Text>) -> NameSet {
        let (run, model) = (self.run, self.run.model());
        let mut seen: NumberMap<Text, ()> = NumberMap::default();
        names.retain(|name| seen.insert(*name, ()).is_none());
        let mut from = 0;
        for _ in 0..SHOWN_ABOVE {
            let below = from..names.len();
            from = names.len();
            for at in below {
                let name = names[at];
                for file in self.tables.class_files.of(name) {
                    let Some(class) = self.class_info(TypeRef { name, file: *file }) else { continue };
                    let base = class.extends.filter(|base| !run.text(*base).is_empty());
                    for written in base.into_iter().chain(class.implements.of(model).iter().copied()) {
                        let above = run.texts.keep(last_segment(before_generics(run.text(written))));
                        if seen.insert(above, ()).is_none() {
                            names.push(above);
                        }
                    }
                }
            }
        }
        names.into_iter().collect()
    }

    /// The type of the point itself, where a base of its class is one of the framework that gives every class below it the
    /// method, and the method returns that class (`Club.find(id)`). None where the framework gives none of the name.
    // port: src/core/symbol-linker.ts#frameworkSelfMember@4c756ccd8214
    pub(crate) fn framework_self_member(self, point: Point, method: Text) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let Some(type_file) = point.type_file else { return Ok(None) };
        let Some(given) = run.facts_for(run.language_of(type_file)).and_then(|stated| stated.self_typed_members) else { return Ok(None) };
        let given = given.of(model);
        let holds = |names: model::List<model::Str>, asked: &str| names.of(model).iter().any(|name| run.text(*name) == asked);
        let asked = run.texts.get(method);
        let query = given.queries.is_some_and(|queries| holds(queries, asked));
        if !query && !holds(given.members, asked) {
            return Ok(None);
        }
        let mut at = TypeRef { name: self.declared_type_name(type_file, point.type_name)?, file: type_file };
        let mut seen = Vec::new();
        while seen.len() < MAX_BASE_DEPTH && !seen.contains(&at) {
            seen.push(at);
            let class = self.class_of(at);
            let written = class.and_then(|class| class.of(model).extends).map_or("", |base| run.text(base));
            let written = written.strip_prefix("::").unwrap_or(written);
            if written.is_empty() {
                return Ok(None);
            }
            if holds(given.bases, written) {
                let itself = Point::of_type(point.type_name, Some(type_file), Text::EMPTY, point.consumer);
                return Ok(Some(Point { container: Some(false), class_side: query, ..itself }));
            }
            let base = run.texts.keep(bare_class_name(written));
            let Some(file) = self.file_of_supertype(written, at.file, class, Some(base))? else { return Ok(None) };
            at = TypeRef { name: self.declared_type_name(file, base)?, file };
        }
        Ok(None)
    }
}

/// The words of a name, which begin at a capital and behind `_`: `fixtureList` has `fixture` and `list`, `HTTPServer` has
/// `http` and `server`.
// port: src/core/symbol-linker.ts#classWords@4e2c9e7cb556
pub(super) fn class_words(name: &str) -> Vec<String> {
    js_regex!(r"[A-Z]+(?![a-z])|[A-Z]?[a-z\d]+", "g").match_all(name).map(|word| word.as_str().to_ascii_lowercase()).collect()
}

/// What stands between the names in the path of a nested class.
const SEPARATORS: [char; 3] = ['.', ':', '$'];

/// The names in the path of a nested class: `path.split(/[.:$]+/)`, where an empty one at an end counts.
pub(super) fn segments(path: &str) -> impl Iterator<Item = &str> {
    let open = path.is_empty() || path.starts_with(SEPARATORS) || path.ends_with(SEPARATORS);
    open.then_some("").into_iter().chain(path.split(SEPARATORS).filter(|name| !name.is_empty()))
}

fn last_segment(path: &str) -> &str {
    path.rsplit(SEPARATORS).next().unwrap_or("")
}

fn before_generics(written: &str) -> &str {
    written.split('<').next().unwrap_or("")
}

/// The name of the type that a property holds, without its arguments and what marks it optional or a list.
pub(super) fn held_type(written: &str) -> String {
    let bare: String = before_generics(written).chars().filter(|part| !matches!(part, '?' | '!' | '[' | ']') && !model::is_space(*part)).collect();
    bare.rsplit(['.', ':']).next().unwrap_or("").to_owned()
}
