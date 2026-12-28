//! Which of several classes of one name in one file a line means by what it writes (`src/core/twin-classes.ts`). Those classes
//! are told apart by where the file declares each.

use super::class_nesting::{classes_open_at, lines};
use super::keys::bare_supertype_name;
use super::twin_classes::{nested_are_members, twins_known_by_owner, written, Block, Holder};
use super::Twins;
use crate::imports::bindings::is_wildcard_import;
use crate::imports::Imports;
use crate::shape::ends_at;
use crate::{Res, Told};
use link_api::{Cached, NumberMap, NumberTable, Run, Text};
use lookup::LookupMap;
use model::{ClassInfo, FileId, ImportInfo, List, Str};
use std::cmp::Reverse;
use std::rc::Rc;

/// What a line writes where it names one of several classes.
#[derive(Clone)]
pub(crate) struct TwinAsked<'a> {
    /// Those the line sees. Who asks reads them, so that this file needs nothing of the imports.
    pub imports: Imports<'a>,
    /// `None` and 0 are one: no line is known.
    pub line: Option<u32>,
    /// The names as the source has them, the last one the class.
    pub written: &'a [Text],
    pub name: Text,
    pub side: TwinSide,
    /// The names that a class of a file inherits; `None` for those that the file itself tells.
    pub inherited: Option<Inherited<'a>>,
    /// The class of the asking file whose header writes the name: its own body is no scope of it.
    pub header: Option<u32>,
}

/// The names of the classes that a class of a file extends, as far as they can be followed, in the order they are found.
pub(crate) type Inherited<'a> = &'a dyn Fn(FileId, u32) -> Res<Rc<[Text]>>;

/// Which side of a class and its companion object a written name means: a member called on it is the object's.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum TwinSide {
    Class,
    Object,
}

/// What the questions of this file have found about the classes of one file.
#[derive(Default)]
pub(super) struct Written {
    paths: Cached<u32, Rc<[Text]>>,
    scopes: Cached<Text, Option<Rc<Scopes>>>,
    /// By the line of the import.
    import_blocks: Cached<u32, Option<ImportBlock>>,
}

/// The classes of one name in two scopes or more.
struct Scopes {
    /// By the written path of the owner, the names joined.
    by_path: LookupMap<String, Vec<u32>>,
    /// By the name right around it.
    by_owner: NumberMap<Text, Vec<u32>>,
    /// Whether `by_owner` holds one.
    owned: bool,
    held: Vec<(u32, Block)>,
}

/// The narrowest declaration around an import: it binds its names there alone.
#[derive(Clone, Copy)]
struct ImportBlock {
    block: Block,
    /// Where it is a class, and not a function that may have the same lines.
    class: Option<u32>,
}

/// A path that may lead to one of the classes. `module`: how many of its first names are the module of an import.
struct Spelling<'t> {
    path: Vec<&'t str>,
    module: Option<usize>,
}

// port: src/core/twin-classes.ts#holds@b28002fc06ee
fn holds(outer: Block, inner: Block) -> bool {
    outer.0 <= inner.0 && inner.1 <= outer.1
}

// port: src/core/twin-classes.ts#size@c24e5a026070
fn size(block: Block) -> i64 {
    lines(block.0, block.1)
}

fn block_of(class: &ClassInfo) -> Block {
    (class.line, class.end_line)
}

/// Whether the name is what an import calls the module that `file` is: its own stem, or the directory it is the index file
/// of.
// port: src/core/twin-classes.ts#namesModule@efe4d9751a1d
pub(crate) fn names_module(file: &str, name: &str) -> bool {
    let mut parts = file.rsplit('/');
    let last = parts.next().unwrap_or("");
    let stem = last.rsplit_once('.').filter(|(_, extension)| !extension.is_empty()).map_or(last, |(stem, _)| stem);
    stem == name || parts.next() == Some(name)
}

/// The one of the items whose block is the narrowest; the first of several alike.
// port: src/core/twin-classes.ts#narrowest@6de15fe4192d
fn narrowest<T>(items: impl Iterator<Item = (T, Block)>) -> Option<(T, Block)> {
    items.reduce(|held, item| if size(item.1) < size(held.1) { item } else { held })
}

/// Adds every supertype that `start` states, and those of each class that `declared` finds for one: by its name and the
/// class that states it. `declared` is given the names of so far, this one with them.
// port: src/core/twin-classes.ts#addSupertypeNames@65ec96a92efd
pub(crate) fn add_supertype_names<'m, T: Copy>(
    run: &Run<'m>,
    names: &mut NumberTable<Text, ()>,
    start: (T, &'m ClassInfo),
    mut declared: impl FnMut(&NumberTable<Text, ()>, Text, T) -> Res<Vec<(T, &'m ClassInfo)>>,
) -> Res<()> {
    let mut queue = vec![start];
    let mut next = 0;
    while let Some((by, class)) = queue.get(next).copied() {
        next += 1;
        for base in class.extends.iter().chain(class.implements.of(run.model())) {
            let name = run.texts.keep(bare_supertype_name(run.text(*base)));
            if name == Text::EMPTY || names.contains(name) {
                continue;
            }
            names.set(name, ());
            queue.extend(declared(names, name, by)?);
        }
    }
    Ok(())
}

impl Twins {
    /// Whether [`held_twin_at`](Self::held_twin_at) tells the class from a namesake of the file, and no narrower one of the
    /// name has the code at the line.
    // port: src/core/twin-classes.ts#isHeldTwin@42507bd18409
    pub(crate) fn is_held_twin(&self, run: &Run, class: u32, line: u32) -> bool {
        self.held_twin_at(run, run.class_name(&self.classes(run)[class as usize]), line) == Some(class)
    }

    /// Whether the file declares the name in two scopes, in a language that tells such classes apart.
    // port: src/core/twin-classes.ts#inSeveralScopes@2f8e5724de63
    pub(crate) fn in_several_scopes(&self, run: &Run, name: Text) -> bool {
        self.scopes_of(run, name).is_some()
    }

    /// Whether an import of the file binds the name, or may, while the file's own classes of it are each an attribute of
    /// another (`from library import Kit` beside `class Club: class Kit(Kit)`): a type written as the bare name is the
    /// imported one. A class that a method declares is none: that method's code names it.
    // port: src/core/twin-classes.ts#nestedBesideImport@db08a6633841
    pub(crate) fn nested_beside_import(&self, run: &Run, name: Text) -> bool {
        let file = run.analysis(self.file);
        let may_bind = |import: &ImportInfo| run.specifiers(import).has(name) || is_wildcard_import(run, import);
        let binds = |import: &ImportInfo| !import.is_type && import.scope(run.model()).is_none() && may_bind(import);
        if !nested_are_members(run, file.language) || !run.imports_of(self.file).iter().any(binds) {
            return false;
        }
        let nesting = self.nesting(run);
        let mut named = self.called(run, name);
        named.len() > 0 && named.all(|c| nesting.members[c as usize].is_some() && nesting.holders[c as usize].is_none())
    }

    /// The function whose own body declares the class, no class between them.
    // port: src/core/twin-classes.ts#directHolder@237ee61d1a59
    fn direct_holder(&self, run: &Run, class: u32) -> Option<Holder> {
        let holder = self.nesting(run).holders[class as usize]?;
        let classes = self.classes(run);
        let own = block_of(&classes[class as usize]);
        let between = |o: Block| o.0 > holder.block.0 && o.0 < own.0 && holds(o, own) && holds(holder.block, o);
        (!classes.iter().any(|o| between(block_of(o)))).then_some(holder)
    }

    /// The class called `leaf` (or `Club::Kit`, the `Kit` of a method of `Club`) that the innermost function around the line
    /// declares in its own body. Of several of one function it is the first.
    // port: src/core/twin-classes.ts#functionLocalClass@1a5216b64b33
    pub(crate) fn function_local_class(&self, run: &Run, leaf: Text, line: u32) -> Option<u32> {
        let (classes, leaf) = (self.classes(run), run.texts.get(leaf));
        let is_called = |class: &ClassInfo| {
            let name = run.texts.get(run.class_name(class));
            name.strip_suffix(leaf).is_some_and(|scope| scope.is_empty() || scope.ends_with("::"))
        };
        let around = |holder: &Holder| holder.block.0 <= line && line <= holder.block.1;
        let holders = &self.nesting(run).holders;
        let held = (0..).zip(classes).filter(|(c, class)| class.extension.is_none() && holders[*c as usize].as_ref().is_some_and(around) && is_called(class));
        let direct = held.filter_map(|(c, class)| Some((c, size(self.direct_holder(run, c)?.block), class.line)));
        direct.min_by_key(|(_, lines, line)| (*lines, *line)).map(|(c, ..)| c)
    }

    /// The class of the name that code at the line can name: one that no function holds, before one that a function around the
    /// line holds, which only code of the `same_file` can.
    // port: src/core/twin-classes.ts#classInReach@598c57e05987
    pub(crate) fn class_in_reach(&self, run: &Run, name: Text, same_file: bool, line: u32) -> Option<u32> {
        let (classes, holders) = (self.classes(run), &self.nesting(run).holders);
        let declared = || self.called(run, name).filter(|class| classes[*class as usize].extension.is_none());
        let around = |holder: &Holder| same_file && holder.block.0 <= line && line <= holder.block.1;
        declared().find(|class| holders[*class as usize].is_none()).or_else(|| declared().find(|class| holders[*class as usize].as_ref().is_some_and(around)))
    }

    /// The names around the class, outermost first, and its own: the path the source writes it by. A function on the way
    /// stands as a step that no written path spells, so what it holds is reached from inside it alone.
    // port: src/core/twin-classes.ts#writtenOwnerPath@c53f3c77b23b
    fn written_owner_path(&self, run: &Run, class: u32) -> Rc<[Text]> {
        self.nesting(run).written.paths.get_or(class, || {
            let classes = self.classes(run);
            let own = block_of(&classes[class as usize]);
            let around =
                |c: &u32| written(run, classes, *c) && holds(block_of(&classes[*c as usize]), own) && size(block_of(&classes[*c as usize])) > size(own);
            let mut steps: Vec<u32> = (0..classes.len() as u32).filter(around).collect();
            steps.sort_by_key(|c| Reverse(size(block_of(&classes[*c as usize]))));
            let mut path = Vec::new();
            for c in steps.into_iter().chain([class]) {
                let step = &classes[c as usize];
                path.extend(self.direct_holder(run, c).map(|holder| run.texts.keep(&format!("{}(){}", run.texts.get(holder.name), holder.block.0))));
                path.extend(step.owner(run.model()).into_iter().flat_map(|owner| run.text(owner).split('.')).map(|part| run.texts.keep(part)));
                path.push(run.class_name(step));
            }
            path.into()
        })
    }

    /// The one class `name` that the body of the class `owner` declares, before a companion of the name.
    // port: src/core/symbol-linker.ts#classNestedIn@a1a858ca0e8d
    pub(crate) fn nested_in(&self, run: &Run, owner: u32, name: Text) -> Option<u32> {
        if !twins_known_by_owner(run, run.language_of(self.file)) {
            return None;
        }
        let path = self.written_owner_path(run, owner);
        let joined = |path: &[Text]| joined(run, path);
        let path = joined(&[&path[..], &[name]].concat());
        let (classes, mut first) = (self.classes(run), None);
        for class in self.called(run, name).filter(|class| written(run, classes, *class) && joined(&self.written_owner_path(run, *class)) == path) {
            if classes[class as usize].companion_object(run.model()).is_none() {
                return Some(class);
            }
            first = first.or(Some(class));
        }
        first
    }

    /// The classes called `name` where the file declares them in two scopes or more. A class and its companion alone are one
    /// type under one name.
    // port: src/core/twin-classes.ts#twinsOf@6bbcd2226f2a
    fn scopes_of(&self, run: &Run, name: Text) -> Option<Rc<Scopes>> {
        if !self.has(name) || !twins_known_by_owner(run, run.language_of(self.file)) {
            return None;
        }
        self.nesting(run).written.scopes.get_or(name, || {
            let mut made = Scopes { by_path: LookupMap::default(), by_owner: NumberMap::default(), owned: false, held: Vec::new() };
            for class in self.called(run, name).filter(|c| written(run, self.classes(run), *c)) {
                let path = self.written_owner_path(run, class);
                made.by_path.entry(joined(run, &path)).or_default().push(class);
                if let Some(holder) = self.direct_holder(run, class) {
                    made.held.push((class, holder.block));
                } else if let [.., owner, _] = path[..] {
                    made.by_owner.entry(owner).or_default().push(class);
                    made.owned = true;
                }
            }
            (made.by_path.len() > 1).then(|| Rc::new(made))
        })
    }

    // port: src/core/twin-classes.ts#importBlock@96ea234cf8cc
    fn import_block(&self, run: &Run, line: u32) -> Option<ImportBlock> {
        self.nesting(run).written.import_blocks.get_or(line, || {
            let (model, file) = (run.model(), run.analysis(self.file));
            let classes = file.classes.of(model);
            let functions = file.functions.of(model).iter().chain(classes.iter().flat_map(|c| c.methods.of(model)));
            let own = classes.iter().enumerate().map(|(c, class)| (Some(c as u32), block_of(class)));
            let blocks = own.chain(functions.map(|f| (None, (f.line, f.end_line))));
            narrowest(blocks.filter(|(_, block)| holds(*block, (line, line)))).map(|(class, block)| ImportBlock { block, class })
        })
    }

    /// Whether a function that the class declares holds the line below its header: a name written there sees nothing that the
    /// class body binds.
    // port: src/core/twin-classes.ts#insideFunctionOf@2f2aadd0ad82
    pub(crate) fn inside_function_of(&self, run: &Run, class: u32, line: u32) -> bool {
        let (model, class) = (run.model(), &self.classes(run)[class as usize]);
        let mut functions = class.methods.of(model).iter().chain(run.analysis(self.file).functions.of(model));
        functions.any(|f| f.line >= class.line && f.line < line && line <= f.end_line)
    }

    /// The names that a class of the file extends, followed through the file's own classes.
    // port: src/core/twin-classes.ts#inheritedInFile@84b6948e21e1
    fn inherited_in_file(&self, run: &Run, class: u32) -> Res<Rc<[Text]>> {
        let classes = self.classes(run);
        let mut names = NumberTable::default();
        add_supertype_names(run, &mut names, ((), &classes[class as usize]), |_, name, ()| {
            Ok(self.called(run, name).map(|c| ((), &classes[c as usize])).collect())
        })?;
        Ok(names.rows().iter().map(|(name, ())| *name).collect())
    }

    /// The one of the classes `from.name` of the file of `target` that `from.written` means. `self` are the twins of the file
    /// that writes it. The scopes around the line are asked from the inside out, each for what it declares, what its class
    /// inherits, and what an import written in it binds; then the file's imports and its package. `None` where the file
    /// declares the name in one scope, nothing names one of the classes, or two are named equally well. Where a nested class
    /// is an attribute of its owner (`nestedClassesAreMembers`), a bare name sees the class body it is written in alone: not
    /// from a method in it, not from a class nested in it, not what the class inherits. A path (`Junior.Kit`) does reach what
    /// its owner inherits.
    // port: src/core/twin-classes.ts#namedTwin@bb7394af9410
    pub(crate) fn named_twin(&self, run: &Run, from: TwinAsked, target: &Twins) -> Res<Option<u32>> {
        let line = from.line.filter(|line| *line != 0);
        let Some(scopes) = target.scopes_of(run, from.name) else {
            // A function's own class is that function's in every language that has them.
            let near = line.filter(|_| self.file == target.file && from.written.len() == 1 && !twins_known_by_owner(run, run.language_of(target.file)));
            return Ok(near.and_then(|line| self.function_twin(run, line, from.name, false)));
        };
        let [head, rest @ ..] = from.written else { return Ok(None) };
        let members = nested_are_members(run, run.language_of(target.file));
        let at_line = |block: Block| line.is_none_or(|line| holds(block, (line, line)));
        let imports = from.imports.iter().map(|import| (import, self.import_block(run, import.line)));
        let imports = imports.filter(|(_, block)| block.is_none_or(|block| at_line(block.block))).collect();
        Question { run, here: self, target, own: self.file == target.file, line, head: *head, rest, from, members, scopes: &scopes, imports }.answer()
    }
}

fn joined(run: &Run, path: &[Text]) -> String {
    path.iter().map(|part| run.texts.get(*part)).collect::<Vec<_>>().join(".")
}

/// [`Twins::named_twin`] where the file declares the name in several scopes. `Told`: whether something says which class is
/// meant, and `Told(None)` where it says two or none of them.
struct Question<'q, 'm> {
    run: &'q Run<'m>,
    here: &'q Twins,
    target: &'q Twins,
    own: bool,
    line: Option<u32>,
    head: Text,
    /// What is written behind `head`.
    rest: &'q [Text],
    from: TwinAsked<'q>,
    members: bool,
    scopes: &'q Scopes,
    /// Those that bind at the line, with the declaration each stands in.
    imports: Vec<(&'q ImportInfo, Option<ImportBlock>)>,
}

impl<'q, 'm> Question<'q, 'm> {
    fn answer(self) -> Res<Option<u32>> {
        for step in [Self::by_the_scopes, Self::by_the_file, Self::by_any_class, Self::by_the_owner] {
            match step(&self)? {
                Told::Is(class) => return Ok(Some(class)),
                Told::Nothing => return Ok(None),
                Told::Unsaid => {}
            }
        }
        // As written in full, or a top-level name in scope in its own package and in those inside it.
        let package = |twins: &Twins| twins.package(self.run);
        let inside = package(self.here).strip_prefix(package(self.target)).is_some_and(|below| below.is_empty() || below.starts_with('.'));
        if self.rest.is_empty() && !inside {
            return Ok(None);
        }
        let written = Spelling { path: self.written().collect(), module: None };
        Ok(self.spelled(&[written]).and_then(|classes| self.sided(classes)))
    }

    /// What the classes around the line say, the innermost first, and then the class whose header writes the name.
    fn by_the_scopes(&self) -> Res<Told<u32>> {
        for scope in self.open_classes() {
            let path = self.here.written_owner_path(self.run, scope);
            let bases = |said| if said == Told::Unsaid && !self.members { self.through_bases(scope) } else { Ok(said) };
            let mut said = self.inside(Some(scope));
            said = said.or(|| self.nested_at(&path));
            said = bases(said)?;
            said = said.or(|| {
                self.through_imports(self.imports.iter().filter(|(_, block)| block.is_some_and(|block| block.class == Some(scope))).map(|(import, _)| *import))
            });
            said = said.or(|| self.stated_owners(scope));
            if said != Told::Unsaid {
                return Ok(said);
            }
        }
        Ok(self.from.header.map_or(Told::Unsaid, |header| self.stated_owners(header)))
    }

    /// The classes that the line stands in, the innermost first.
    fn open_classes(&self) -> Vec<u32> {
        let Some(line) = self.line else { return Vec::new() };
        let mut open = classes_open_at(self.run.model(), self.here.classes(self.run), line, true);
        open.retain(|c| Some(*c) != self.from.header);
        if self.members {
            open.truncate(1);
            open.retain(|c| !self.here.inside_function_of(self.run, *c, line));
        }
        open
    }

    /// What the file says outside its classes: the functions around the line, its top, and its imports.
    fn by_the_file(&self) -> Res<Told<u32>> {
        let at_top = self.imports.iter().filter(|(_, block)| block.is_none()).map(|(import, _)| *import);
        Ok(self.inside(None).or(|| self.nested_at(&[])).or(|| self.through_imports(at_top)))
    }

    /// Where no line says which class of the file writes the name: what any of them inherits.
    fn by_any_class(&self) -> Res<Told<u32>> {
        let mut said = Told::Unsaid;
        if self.line.is_some() || self.members {
            return Ok(said);
        }
        for class in 0..self.here.classes(self.run).len() as u32 {
            let base = self.through_bases(class)?;
            if base != Told::Unsaid && said != Told::Unsaid && base != said {
                return Ok(Told::Nothing);
            }
            said = said.or(|| base);
        }
        Ok(said)
    }

    /// `Junior.Kit`: the class that the nearest base of `Junior` nests, unless a nearer body binds the name to something
    /// else.
    fn by_the_owner(&self) -> Res<Told<u32>> {
        let [.., owner, _] = self.from.written else { return Ok(Told::Unsaid) };
        if !self.members {
            return Ok(Told::Unsaid);
        }
        let run = self.run;
        for twins in [self.target, self.here].into_iter().take(if self.own { 1 } else { 2 }) {
            let classes = twins.classes(run);
            let mut owners = twins.called(run, *owner).filter(|c| written(run, classes, *c));
            let (Some(first), None) = (owners.next(), owners.next()) else { continue };
            let bound = |c: u32| classes[c as usize].bound_members(run.model());
            let binds = |name: Text| {
                twins.called(run, name).filter_map(bound).any(|members| members.of(run.model()).iter().any(|b| self.from.name == Text::from(b.name)))
            };
            let nests_or_binds = |name: &Text| self.scopes.by_owner.contains_key(name) || binds(*name);
            let mut heir = Some(*owner).filter(nests_or_binds);
            if heir.is_none() {
                heir = self.inherited(twins, first)?.iter().copied().find(nests_or_binds);
            }
            if let Some(heir) = heir.and_then(Text::said) {
                return Ok(Told::or_nothing(self.scopes.by_owner.get(&heir).and_then(|classes| self.sided(classes))));
            }
        }
        Ok(Told::Unsaid)
    }

    fn written(&self) -> impl Iterator<Item = &'q str> + use<'q, 'm> {
        let run = self.run;
        self.from.written.iter().map(|name| run.texts.get(*name))
    }

    fn inherited(&self, twins: &Twins, class: u32) -> Res<Rc<[Text]>> {
        match self.from.inherited {
            Some(inherited) => inherited(twins.file, class),
            None => twins.inherited_in_file(self.run, class),
        }
    }

    /// The one of the classes; of a class and its companion the one on the side that is asked for.
    fn sided(&self, hits: &[u32]) -> Option<u32> {
        let classes = self.target.classes(self.run);
        let on_side = |c: u32| classes[c as usize].companion_object(self.run.model()).is_some() == (self.from.side == TwinSide::Object);
        match hits {
            [one] => Some(*one),
            [one, other] => match (on_side(*one), on_side(*other)) {
                (true, false) => Some(*one),
                (false, true) => Some(*other),
                _ => None,
            },
            _ => None,
        }
    }

    /// The classes whose own path one of `paths` ends with, by the longest such; `None` for two. What is left before it is the
    /// package, which an import may write from its last names on; or, where files are modules, the module of the import or a
    /// path to the file's own.
    fn spelled(&self, paths: &[Spelling]) -> Option<&'q [u32]> {
        let mut best: Option<(String, usize)> = None;
        let mut tied = false;
        for spelling in paths {
            let path = &spelling.path;
            let leads = |cut: &usize| self.scopes.by_path.contains_key(&path[*cut..].join(".")) && (*cut == 0 || self.is_before(spelling, *cut));
            let Some(cut) = (0..path.len()).find(leads) else { continue };
            let (key, length) = (path[cut..].join("."), path.len() - cut);
            match &best {
                Some((_, longest)) if length < *longest => {}
                Some((held, longest)) if length == *longest => tied |= key != *held,
                _ => (best, tied) = (Some((key, length)), false),
            }
        }
        if tied {
            return None;
        }
        Some(best.map_or(&[], |(key, _)| self.scopes.by_path.get(&key).map_or(&[], Vec::as_slice)))
    }

    /// Whether the first `cut` names of a path are where the file of the classes is.
    fn is_before(&self, spelling: &Spelling, cut: usize) -> bool {
        if self.members {
            let file = self.run.path(self.target.file);
            return spelling.module == Some(cut) || (cut > spelling.module.unwrap_or(0) && names_module(file, spelling.path[cut - 1]));
        }
        ends_at(self.target.package(self.run), &spelling.path[..cut].join("."), ".")
    }

    /// What the imports say of the name.
    fn through_imports(&self, imports: impl Iterator<Item = &'q ImportInfo> + Clone) -> Told<u32> {
        let run = self.run;
        let bound: Vec<Spelling> = imports.clone().filter_map(|import| self.bound_by(import)).collect();
        if !bound.is_empty() {
            return Told::or_nothing(self.spelled(&bound).and_then(|classes| self.sided(classes)));
        }
        let wild = imports.filter_map(|import| {
            let module = match import.in_scope {
                Some(scope) => {
                    let scope = scope.of(run.model());
                    let hides = |except: List<Str>| except.of(run.model()).iter().any(|name| self.head == Text::from(*name));
                    (scope.names.is_none() && !scope.except.is_some_and(hides)).then_some(scope.module)
                }
                None => is_wildcard_import(run, import).then_some(import.source),
            };
            Some(Spelling { path: run.text(module?).split('.').chain(self.written()).collect(), module: None })
        });
        match self.spelled(&wild.collect::<Vec<_>>()) {
            None => Told::Nothing,
            Some([]) => Told::Unsaid,
            Some(classes) => Told::or_nothing(self.sided(classes)),
        }
    }

    /// The path that the written names stand for, where the import binds the first of them.
    fn bound_by(&self, import: &ImportInfo) -> Option<Spelling<'q>> {
        let (run, model, imports) = (self.run, self.run.model(), &self.from.imports);
        let renamed = import.aliases(model).and_then(|aliases| aliases.get(model, run.texts.in_model(self.head)?)).map(|name| Text::from(*name));
        let exported = run.texts.get(renamed.or_else(|| imports.lists(run, import, self.head).then_some(self.head))?);
        let mut path: Vec<&str> = run.text(import.source).split('.').collect();
        let module = Some(path.len());
        // `import cup.table as t`: `t` is the module, where files are modules.
        let names_the_module = self.members && import.is_namespace && !path.contains(&run.texts.get(self.head));
        // `import league.HomeTable.Entry` states the name in its path, `import league.HomeTable.{Entry, Row}` beside it.
        if !names_the_module && (path.last() != Some(&exported) || imports.names(run, import).nth(1).is_some()) {
            path.push(exported);
        }
        path.extend(self.rest.iter().map(|name| run.texts.get(*name)));
        Some(Spelling { path, module })
    }

    /// What the supertypes of a class of the asking file say of a bare name.
    fn through_bases(&self, class: u32) -> Res<Told<u32>> {
        let own = &self.here.classes(self.run)[class as usize];
        if !self.rest.is_empty() || !self.scopes.owned || (own.extends.is_none_or(|base| self.run.text(base).is_empty()) && own.implements.is_empty()) {
            return Ok(Told::Unsaid);
        }
        let names = self.inherited(self.here, class)?;
        let hits: Vec<u32> = names.iter().filter_map(|name| self.scopes.by_owner.get(name)).flatten().copied().collect();
        let Some(first) = hits.first() else { return Ok(Told::Unsaid) };
        let path = |c: u32| joined(self.run, &self.target.written_owner_path(self.run, c));
        let one = path(*first);
        Ok(Told::or_nothing(hits.iter().all(|c| path(*c) == one).then(|| self.sided(&hits)).flatten()))
    }

    /// What the functions around the line and the imports in them say, of those inside `scope` (`None`: the file).
    fn inside(&self, scope: Option<u32>) -> Told<u32> {
        let around = scope.map(|scope| block_of(&self.here.classes(self.run)[scope as usize]));
        let within = |block: Block| around.is_none_or(|around| holds(around, block));
        let holds_line = |block: Block| self.own && self.line.is_some_and(|line| holds(block, (line, line)));
        let near = || self.scopes.held.iter().copied().filter(|(_, holder)| holds_line(*holder) && within(*holder));
        if let Some((_, nearest)) = narrowest(near()) {
            let hits: Vec<u32> = near().filter(|(_, holder)| *holder == nearest).map(|(class, _)| class).collect();
            return Told::or_nothing(self.sided(&hits));
        }
        let bound = |block: ImportBlock| (scope.is_none() || block.class != scope) && within(block.block);
        self.through_imports(self.imports.iter().filter(|(_, block)| block.is_some_and(bound)).map(|(import, _)| *import))
    }

    /// The classes that the asking file declares under the path and the written names.
    fn nested_at(&self, path: &[Text]) -> Told<u32> {
        let texts = &self.run.texts;
        let key = || path.iter().chain(self.from.written).map(|name| texts.get(*name)).collect::<Vec<_>>().join(".");
        let hits = self.own.then(|| self.scopes.by_path.get(&key())).flatten();
        hits.map_or(Told::Unsaid, |hits| Told::or_nothing(self.sided(hits)))
    }

    /// What is declared beside the class in the owners that a plugin states of it on its own line, which no line range shows.
    fn stated_owners(&self, class: u32) -> Told<u32> {
        let path = self.here.written_owner_path(self.run, class);
        let owner = self.here.classes(self.run)[class as usize].owner(self.run.model());
        let owners = owner.map_or(0, |owner| self.run.text(owner).split('.').count());
        (1..=owners).fold(Told::Unsaid, |said, n| said.or(|| self.nested_at(&path[..path.len() - n])))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::with_facts;

    const FACTS: [&str; 2] =
        [r#"{"scala":{"has":{},"twinClassesByOwner":true},"python":{"has":{},"nestedClassesAreMembers":{}},"go":{"has":{}},"typescript":{"has":{}}}"#, "{}"];

    /// Two tables that each nest an `Entry`, a class that extends one of them, and a function with an `Entry` of its own.
    const TABLES: &str = r#""packageName":"cup.table","classes":[
        {"name":"HomeTable","line":1,"endLine":9},{"name":"Entry","line":2,"endLine":4},{"name":"AwayTable","line":11,"endLine":19},{"name":"Entry","line":12,"endLine":14},
        {"name":"Junior","line":21,"endLine":29,"extends":"HomeTable","methods":[{"name":"play","line":23,"endLine":25}]},{"name":"Entry","line":41,"endLine":42}],
        "functions":[{"name":"draw","line":40,"endLine":49}]"#;

    struct Line<'a> {
        from: &'a str,
        line: Option<u32>,
        side: TwinSide,
        header: Option<u32>,
    }

    /// The line of the class that `written` means there; the last name is the class.
    fn named(run: &Run, at: Line, target: &str, written: &[&str]) -> Option<u32> {
        let twins = |path: &str| Twins::of(run, run.file(path).expect("a file of the test"));
        let (from, target) = (twins(at.from), twins(target));
        let written: Vec<Text> = written.iter().map(|name| run.texts.keep(name)).collect();
        let name = *written.last().unwrap();
        let asked =
            TwinAsked { imports: run.imports_of(from.file).into(), line: at.line, written: &written, name, side: at.side, inherited: None, header: at.header };
        from.named_twin(run, asked, &target).unwrap().map(|class| target.classes(run)[class as usize].line)
    }

    fn on(from: &str, line: u32) -> Line<'_> {
        Line { from, line: Some(line), side: TwinSide::Class, header: None }
    }

    fn with_files(language: &str, files: &[(&str, &str)], ask: impl FnOnce(&Run)) {
        let files: Vec<String> = files.iter().map(|(path, holds)| format!(r#"{{"filePath":"{path}","language":"{language}",{holds}}}"#)).collect();
        with_facts(&format!("[{}]", files.join(",")), FACTS, ask);
    }

    #[test]
    fn a_line_means_the_class_that_its_own_scopes_declare() {
        with_files("scala", &[("table", TABLES)], |run| {
            let entry = |line| named(run, on("table", line), "table", &["Entry"]);
            assert_eq!([3, 8, 13, 18].map(entry), [Some(2), Some(2), Some(12), Some(12)]);
            assert_eq!(entry(22), Some(2), "`Junior` inherits it");
            assert_eq!(entry(45), Some(41), "the function's own");
            assert_eq!(entry(60), None, "no scope has it");
            let away = |line| named(run, on("table", line), "table", &["AwayTable", "Entry"]);
            assert_eq!([3, 60].map(away), [Some(12); 2]);
            assert_eq!(named(run, on("table", 60), "table", &["cup", "table", "HomeTable", "Entry"]), Some(2));
            assert_eq!(named(run, on("table", 60), "table", &["club", "HomeTable", "Entry"]), None);
            assert_eq!(named(run, on("table", 3), "table", &["Junior"]), None, "declared once");
        });
    }

    #[test]
    fn a_name_without_a_line_means_what_any_class_inherits_unless_two_differ() {
        let nowhere = || Line { line: None, ..on("table", 0) };
        with_files("scala", &[("table", TABLES)], |run| assert_eq!(named(run, nowhere(), "table", &["Entry"]), Some(2)));
        let both = TABLES.replace(r#""endLine":19}"#, r#""endLine":19},{"name":"Senior","line":31,"endLine":32,"extends":"AwayTable"}"#);
        with_files("scala", &[("table", &both)], |run| assert_eq!(named(run, nowhere(), "table", &["Entry"]), None));
    }

    #[test]
    fn a_header_sees_nothing_of_its_own_body() {
        with_files("scala", &[("table", TABLES)], |run| {
            assert_eq!(named(run, Line { header: Some(0), ..on("table", 2) }, "table", &["Entry"]), None);
        });
        // A plugin states the owner of the class on the line: what is declared beside it is in scope.
        let owned = r#""classes":[{"name":"Kit","owner":"Home","line":1,"endLine":1},{"name":"Kit","owner":"Away","line":1,"endLine":1},{"name":"Bag","owner":"Away","line":2,"endLine":3}]"#;
        with_files("scala", &[("table", owned)], |run| {
            let twins = Twins::of(run, run.files()[0].file_path);
            let kit = run.texts.keep("Kit");
            let written = [kit];
            let asked = |header| TwinAsked {
                imports: [].as_slice().into(),
                line: Some(2),
                written: &written,
                name: kit,
                side: TwinSide::Class,
                inherited: None,
                header,
            };
            assert_eq!([None, Some(2)].map(|header| twins.named_twin(run, asked(header), &twins)), [Ok(Some(1)); 2]);
        });
    }

    #[test]
    fn an_import_says_which_class_it_binds() {
        let importing = |imports: &str| format!(r#""packageName":"club","imports":[{imports}],"classes":[{{"name":"Coach","line":10,"endLine":19}}]"#);
        let cases: &[(&str, &[&str], u32, Option<u32>)] = &[
            (r#"{"source":"cup.table.HomeTable.Entry","specifiers":["Entry"],"line":1}"#, &["Entry"], 12, Some(2)),
            (r#"{"source":"cup.table.AwayTable","specifiers":["Entry","Row"],"line":1}"#, &["Entry"], 12, Some(12)),
            (r#"{"source":"table.AwayTable","specifiers":["Entry"],"line":1}"#, &["Entry"], 12, Some(12)),
            (r#"{"source":"other.AwayTable","specifiers":["Entry"],"line":1}"#, &["Entry"], 12, None),
            (r#"{"source":"cup.table","specifiers":["Table"],"aliases":{"Table":"AwayTable"},"line":1}"#, &["Table", "Entry"], 12, Some(12)),
            // Two that are named equally well.
            (
                r#"{"source":"cup.table.HomeTable","specifiers":["Entry"],"line":1},{"source":"cup.table.AwayTable","specifiers":["Entry"],"line":2}"#,
                &["Entry"],
                12,
                None,
            ),
            (r#"{"source":"cup.table.HomeTable","isNamespace":true,"line":1}"#, &["Entry"], 12, Some(2)),
            (r#"{"source":"","specifiers":["x"],"inScope":{"module":"cup.table.AwayTable"},"line":1}"#, &["Entry"], 12, Some(12)),
            (r#"{"source":"","specifiers":["x"],"inScope":{"module":"cup.table.AwayTable","except":["Entry"]},"line":1}"#, &["Entry"], 12, None),
            // Written in a class it binds there alone.
            (r#"{"source":"cup.table.HomeTable.Entry","specifiers":["Entry"],"line":11}"#, &["Entry"], 12, Some(2)),
            (r#"{"source":"cup.table.HomeTable.Entry","specifiers":["Entry"],"line":11}"#, &["Entry"], 30, None),
        ];
        for (imports, written, line, meant) in cases {
            with_files("scala", &[("table", TABLES), ("coach", &importing(imports))], |run| {
                assert_eq!(named(run, on("coach", *line), "table", written), *meant, "{imports} {line}");
            });
        }
    }

    #[test]
    fn of_a_class_and_its_companion_the_side_tells() {
        let kits = r#""classes":[{"name":"Home","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3},{"name":"Kit","line":4,"endLine":5,"companionObject":true},{"name":"Kit","line":20,"endLine":21}]"#;
        with_files("scala", &[("kits", kits)], |run| {
            let kit = |side| named(run, Line { side, ..on("kits", 7) }, "kits", &["Kit"]);
            assert_eq!([TwinSide::Class, TwinSide::Object].map(kit), [Some(2), Some(4)]);
        });
        // The two alone are one type under one name.
        let pair = r#""classes":[{"name":"Kit","line":2,"endLine":3},{"name":"Kit","line":4,"endLine":5,"companionObject":true}]"#;
        with_files("scala", &[("kits", pair)], |run| {
            assert_eq!(named(run, on("kits", 2), "kits", &["Kit"]), None);
            assert!(!Twins::of(run, run.files()[0].file_path).in_several_scopes(run, run.texts.keep("Kit")));
        });
    }

    #[test]
    fn a_nested_class_that_is_an_attribute_is_reached_by_its_owner() {
        let kits = r#""classes":[{"name":"Club","line":1,"endLine":9,"methods":[{"name":"play","line":4,"endLine":6}]},{"name":"Kit","line":2,"endLine":3},
            {"name":"Side","line":11,"endLine":19},{"name":"Kit","line":12,"endLine":13},{"name":"Junior","line":21,"endLine":29,"extends":"Club"},
            {"name":"Senior","line":31,"endLine":39,"extends":"Side","boundMembers":[{"name":"Kit"}]},{"name":"Kit","line":41,"endLine":42}]"#;
        let match_day =
            r#""imports":[{"source":"league.kits","specifiers":["t"],"isNamespace":true,"line":1},{"source":"league.kits","specifiers":["Side"],"line":2}]"#;
        with_files("python", &[("league/kits.py", kits), ("match.py", match_day)], |run| {
            let at = |line, written: &[&str]| named(run, on("league/kits.py", line), "league/kits.py", written);
            assert_eq!([at(8, &["Kit"]), at(5, &["Kit"]), at(22, &["Kit"])], [Some(2), Some(41), Some(41)], "a method and an heir do not see it");
            assert_eq!([at(50, &["Junior", "Kit"]), at(50, &["Senior", "Kit"])], [Some(2), None], "a nearer body binds it to something else");
            let from = |written: &[&str]| named(run, on("match.py", 5), "league/kits.py", written);
            assert_eq!([from(&["t", "Club", "Kit"]), from(&["Side", "Kit"]), from(&["Junior", "Kit"])], [Some(2), Some(12), Some(2)]);
            assert_eq!(from(&["t", "Junior", "Kit"]), None, "an import binds the path, and no class is written at it");
        });
    }

    #[test]
    fn where_an_owner_tells_nothing_a_function_tells_its_own_class() {
        let holding =
            r#""classes":[{"name":"Kit","line":2,"endLine":3},{"name":"Kit","line":20,"endLine":21}],"functions":[{"name":"draw","line":1,"endLine":9}]"#;
        with_files("typescript", &[("a.ts", holding), ("b.ts", r#""classes":[]"#)], |run| {
            assert_eq!(named(run, on("a.ts", 5), "a.ts", &["Kit"]), Some(2));
            assert_eq!([named(run, on("a.ts", 0), "a.ts", &["Kit"]), named(run, on("a.ts", 5), "a.ts", &["x", "Kit"])], [None; 2]);
            assert_eq!(named(run, on("b.ts", 5), "a.ts", &["Kit"]), None);
        });
    }

    #[test]
    fn who_asks_can_say_what_a_class_inherits() {
        with_files("scala", &[("table", TABLES)], |run| {
            let twins = Twins::of(run, run.files()[0].file_path);
            let [entry, away] = ["Entry", "AwayTable"].map(|name| run.texts.keep(name));
            let inherited = |_: FileId, class: u32| -> Res<Rc<[Text]>> { Ok(if class == 4 { [away].into() } else { [].into() }) };
            let asked = TwinAsked {
                imports: [].as_slice().into(),
                line: Some(22),
                written: &[entry],
                name: entry,
                side: TwinSide::Class,
                inherited: Some(&inherited),
                header: None,
            };
            assert_eq!(twins.named_twin(run, asked, &twins), Ok(Some(3)));
        });
    }

    #[test]
    fn an_import_beside_a_nested_class_of_its_name() {
        let beside = |import: &str, line: u32| {
            let holds = format!(r#""imports":[{import}],"classes":[{{"name":"Club","line":1,"endLine":9}},{{"name":"Kit","line":{line},"endLine":{line}}}]"#);
            let mut both = false;
            with_files("python", &[("a.py", &holds)], |run| both = Twins::of(run, run.files()[0].file_path).nested_beside_import(run, run.texts.keep("Kit")));
            both
        };
        let named = r#"{"source":"library","specifiers":["Kit"]}"#;
        assert_eq!([2, 12].map(|line| beside(named, line)), [true, false]);
        assert!(beside(r#"{"source":"library","isNamespace":true}"#, 2));
        assert_eq!(
            [r#"{"source":"library","specifiers":["Kit"],"isType":true}"#, r#"{"source":"library","specifiers":["Bag"]}"#].map(|import| beside(import, 2)),
            [false; 2]
        );
        with_files(
            "go",
            &[(
                "a.go",
                r#""imports":[{"source":"library","specifiers":["Kit"]}],"classes":[{"name":"Club","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3}]"#,
            )],
            |run| {
                assert!(!Twins::of(run, run.files()[0].file_path).nested_beside_import(run, run.texts.keep("Kit")));
            },
        );
    }
}
