//! The interfaces and what implements them (`buildInterfaceImplMap` of `src/core/symbol-linker.ts`).

use super::signatures::{signature_of, Signatures};
use crate::classes::declaration::declared_supertypes;
use crate::context::Told;
use crate::languages::{same_type_space, types_span_files};
use crate::lookup::pick::{closest_by_dir, path_to};
use crate::name_set::NameSet;
use crate::tables::{bare_supertype_name, class_key, declares_types};
use crate::tables::{Implementation, InterfaceEntry, InterfaceId, InterfaceMethod, Interfaces, MethodPlace, MethodSet, MethodSetId};
use crate::tables::{MethodSignature, TwinAsked, TwinSide, TypeRef};
use crate::{Cx, Res};
use link_api::{NumberMap, NumberTable, Text};
use link_shared::dir_with_slash;
use model::{ClassInfo, ClassInfoKind, FileAnalysis, FileId, Id, List, Str};
use std::mem::take;

/// Every interface, with the classes that implement it and the interfaces that extend it.
// port: src/core/symbol-linker.ts#buildInterfaceImplMap@8232a2b1ff23
pub(crate) fn interfaces(cx: Cx) -> Res<Interfaces> {
    let files = cx.run.files().iter().filter(|file| declares_types(cx.run, file)).collect();
    let mut making = Making { cx, files, out: Interfaces::default(), by_name: NumberMap::default() };
    making.declare();
    making.give_embedded();
    making.place_defined_types();
    making.attach()?;
    making.match_shapes()?;
    Ok(making.out)
}

/// A class with its place in its file.
struct Class<'m> {
    at: u32,
    info: &'m ClassInfo,
}

fn classes<'m>(cx: Cx<'_, 'm>, file: &'m FileAnalysis) -> impl Iterator<Item = Class<'m>> {
    file.classes.of(cx.run.model()).iter().zip(0..).map(|(info, at)| Class { at, info })
}

fn is_interface(class: &ClassInfo) -> bool {
    class.kind == Some(ClassInfoKind::Interface)
}

/// The types that the class embeds, as they are written.
fn embedded<'m>(cx: Cx<'_, 'm>, class: &ClassInfo) -> &'m [Str] {
    class.embeds(cx.run.model()).map_or(&[], |embeds: List<Str>| embeds.of(cx.run.model()))
}

/// The table while it is made.
struct Making<'r, 'm> {
    cx: Cx<'r, 'm>,
    files: Vec<&'m FileAnalysis>,
    out: Interfaces,
    /// The entries of a name (`interfacesNamed`). One whose key a later interface took is none of them.
    by_name: NumberMap<Text, Vec<InterfaceId>>,
}

impl<'r, 'm> Making<'r, 'm> {
    /// The key of an interface. Two objects of a file may each declare one of a name, or two of one name and another number of
    /// type parameters: each has its own.
    fn key_of(&self, file: FileId, class: &Class) -> Text {
        let (run, twins) = (self.cx.run, self.cx.twins(file));
        if twins.in_several_scopes(run, run.class_name(class.info)) {
            class_key(run, class.info)
        } else {
            twins.count_twin_name(run, class.at)
        }
    }

    /// An entry for each interface that a class declares.
    // port: src/core/symbol-linker.ts#interfacesNamed@be1104a59f39
    fn declare(&mut self) {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        for file in &self.files {
            let path = file.file_path;
            for (class, id) in classes(cx, file).zip(file.classes.ids()).filter(|(class, _)| is_interface(class.info)) {
                let info = class.info;
                let method = |(method, function): (&'m model::FunctionInfo, Id<model::FunctionInfo>)| InterfaceMethod {
                    name: Text::from(method.name),
                    line: method.line,
                    arity: Some(method.params.len() as u32),
                    signature: Some(signature_of(run, method, info, path)),
                    function,
                    inherited: false,
                };
                let entry = InterfaceEntry {
                    name: run.class_name(info),
                    file: path,
                    declaration: Some(id),
                    structural: info.structural(model).unwrap_or(false),
                    methods: info.methods.of(model).iter().zip(info.methods.ids()).map(method).collect(),
                    impls: Vec::new(),
                    extended_by: Vec::new(),
                    over: None,
                };
                let key = self.key_of(path, &class);
                self.out.set(path, key, entry);
            }
        }
        for (_, id) in self.out.rows() {
            self.by_name.entry(self.out.at(*id).name).or_default().push(*id);
        }
    }

    fn named(&self, name: Text) -> &[InterfaceId] {
        self.by_name.get(&name).map_or(&[], Vec::as_slice)
    }

    fn file_of(&self, id: InterfaceId) -> FileId {
        self.out.at(id).file
    }

    /// The entries of the name that the file can name.
    fn seen_by(&self, file: FileId, name: Text) -> impl Iterator<Item = InterfaceId> + use<'_, 'r, 'm> {
        let run = self.cx.run;
        self.named(name).iter().copied().filter(move |id| same_type_space(run, file, self.file_of(*id)))
    }

    /// Gives a structural interface that is built from others their methods too, where every one it names is a structural
    /// interface of the project. Otherwise its methods are not all known, and matching some of them would take in types that
    /// do not satisfy it: it is structural no more.
    fn give_embedded(&mut self) {
        let (cx, run) = (self.cx, self.cx.run);
        let mut embeds: NumberTable<InterfaceId, Vec<Text>> = NumberTable::default();
        for file in &self.files {
            for class in classes(cx, file) {
                let written = embedded(cx, class.info);
                if !is_interface(class.info) || written.is_empty() || class.info.structural(run.model()) != Some(true) {
                    continue;
                }
                if let Some(entry) = self.out.id_of(file.file_path, run.class_name(class.info)) {
                    embeds.set(entry, written.iter().map(|name| run.texts.keep(bare_supertype_name(run.text(*name)))).collect());
                }
            }
        }
        let mut done = NumberMap::default();
        for (entry, _) in embeds.rows() {
            self.flatten(*entry, &embeds, &mut done, &mut Vec::new());
        }
    }

    /// Whether all methods of the interface are known, once those of the ones it embeds are among them.
    fn flatten(
        &mut self,
        entry: InterfaceId,
        embeds: &NumberTable<InterfaceId, Vec<Text>>,
        done: &mut NumberMap<InterfaceId, ()>,
        around: &mut Vec<InterfaceId>,
    ) -> bool {
        let Some(names) = embeds.get(entry).filter(|_| !done.contains_key(&entry)) else { return self.out.at(entry).structural };
        if around.contains(&entry) {
            return false;
        }
        around.push(entry);
        let file = self.file_of(entry);
        for name in names {
            let mut defs = self.seen_by(file, *name).filter(|def| *def != entry);
            let one = defs.next().filter(|_| defs.next().is_none());
            drop(defs);
            let one = one.filter(|def| self.out.at(*def).structural);
            let Some(def) = one.filter(|def| self.flatten(*def, embeds, done, around)) else {
                self.out.at_mut(entry).structural = false;
                around.pop();
                return false;
            };
            for method in self.out.at(def).methods.clone() {
                let own = &mut self.out.at_mut(entry).methods;
                if own.iter().all(|known| known.name != method.name) {
                    own.push(InterfaceMethod { inherited: true, ..method });
                }
            }
        }
        around.pop();
        done.insert(entry, ());
        true
    }

    /// A defined type written over an interface (Go `type Referee Whistle[Match]`) has the methods of that one: it is an
    /// interface too, never a type without methods. One over a struct, a basic type or a name that the project cannot place is
    /// none. One over another defined type is placed after it.
    fn place_defined_types(&mut self) {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let files = self.files.clone();
        for _ in 0..3 {
            let mut placed = false;
            for file in &files {
                let path = file.file_path;
                for Class { info, .. } in classes(cx, file) {
                    let over = info.defined_over(model).filter(|over| *over != Str::EMPTY);
                    let Some(over) = over.filter(|_| info.kind == Some(ClassInfoKind::Type)) else { continue };
                    let name = run.class_name(info);
                    if self.out.id_of(path, name).is_some() {
                        continue;
                    }
                    let has_methods = |id: &InterfaceId| self.out.at(*id).structural && !self.out.at(*id).methods.is_empty();
                    let defs: Vec<InterfaceId> = self.seen_by(path, Text::from(over)).filter(has_methods).collect();
                    let Some(def) = closest_by_dir(&defs, run.path(path), |id| run.path(self.file_of(*id))) else { continue };
                    let def = self.out.at(*def);
                    let entry = InterfaceEntry {
                        name,
                        file: path,
                        declaration: None,
                        structural: true,
                        methods: def.methods.iter().map(|method| InterfaceMethod { inherited: true, ..method.clone() }).collect(),
                        impls: Vec::new(),
                        extended_by: Vec::new(),
                        over: Some(TypeRef { name: def.name, file: def.file }),
                    };
                    let id = self.out.set(path, name, entry);
                    self.by_name.entry(name).or_default().push(id);
                    placed = true;
                }
            }
            if !placed {
                break;
            }
        }
    }

    /// The interface that a class of the file means by the supertype it writes: the only one, or of those it can name the one
    /// that lies closest. A tie is none rather than the wrong one.
    fn definition_for(&self, supertype: Text, file: FileId, class: (&Class<'m>, Id<ClassInfo>)) -> Res<Option<InterfaceId>> {
        let (cx, run) = (self.cx, self.cx.run);
        let written = run.texts.get(supertype);
        let bare = bare_supertype_name(written);
        let name = run.texts.keep(bare);
        // One written through its package or namespace is that one's interface, or a library's, never a namesake.
        let def = match cx.tables.supertypes.file_of(cx, file, Some(class.1), written)? {
            Told::Unsaid => self.definition_named(name, file),
            Told::Nothing => None,
            Told::Is(pinned) => self.named(name).iter().copied().find(|id| self.file_of(*id) == pinned),
        };
        let Some(def) = def else { return Ok(None) };
        let (def_file, line) = (self.file_of(def), Some(class.0.info.line));
        // `class Store : IStore<Club>` beside `IStore` and `IStore<T>`: the interface of that number, or none where it is a
        // class that has it.
        if let Some(of_count) = cx.tables.arity_twins.named(cx, name, def_file, Some(written), Some((file, line)))? {
            return Ok(self.out.id_of(of_count.file, of_count.name));
        }
        let target = cx.twins(def_file);
        if !target.in_several_scopes(run, name) {
            return Ok(Some(def));
        }
        let path: Vec<Text> = path_to(Some(written), bare)?.into_iter().map(|part| run.texts.keep(part)).collect();
        let asked = TwinAsked { imports: run.imports_of(file), line, written: &path, name, side: TwinSide::Class, inherited: None, header: Some(class.0.at) };
        let twin = cx.twins(file).named_twin(run, asked, target)?;
        Ok(twin.and_then(|twin| self.out.id_of(def_file, class_key(run, &run.analysis(def_file).classes.of(run.model())[twin as usize]))))
    }

    fn definition_named(&self, name: Text, file: FileId) -> Option<InterfaceId> {
        let run = self.cx.run;
        // Of the two that one file declares in different objects, either stands for the file.
        let mut of_file: NumberTable<FileId, InterfaceId> = NumberTable::default();
        for id in self.seen_by(file, name) {
            of_file.set(self.file_of(id), id);
        }
        let mut defs: Vec<InterfaceId> = of_file.rows().iter().map(|(_, id)| *id).collect();
        if defs.len() > 1 {
            // The file's own interface, then one in its own language: a Kotlin class beside a Java interface of the name means
            // the one of Kotlin.
            if let Some(own) = of_file.get(file) {
                return Some(*own);
            }
            let same: Vec<InterfaceId> = defs.iter().copied().filter(|id| run.language_of(self.file_of(*id)) == run.language_of(file)).collect();
            if !same.is_empty() {
                defs = same;
            }
        }
        closest_by_dir(&defs, run.path(file), |id| run.path(self.file_of(*id))).copied()
    }

    /// Hangs each class on the interfaces that it names, among those it implements and those it extends: some languages
    /// (C#) do not tell the two apart. An interface goes to the ones it extends.
    fn attach(&mut self) -> Res<()> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let files = self.files.clone();
        for file in &files {
            let path = file.file_path;
            for (class, id) in classes(cx, file).zip(file.classes.ids()) {
                let supertypes = declared_supertypes(run, class.info, file);
                if is_interface(class.info) {
                    let own = self.out.id_of(path, self.key_of(path, &class));
                    for supertype in supertypes {
                        let entry = self.definition_for(supertype, path, (&class, id))?;
                        if let (Some(entry), Some(own)) = (entry.filter(|_| entry != own), own) {
                            self.out.at_mut(entry).extended_by.push(own);
                        }
                    }
                    continue;
                }
                let mut methods: Option<MethodSetId> = None;
                for supertype in supertypes {
                    let Some(entry) = self.definition_for(supertype, path, (&class, id))? else { continue };
                    let name = run.class_name(class.info);
                    let twins = cx.twins(path);
                    let twin = twins.in_several_scopes(run, name) || twins.is_held_twin(run, class.at, class.info.line);
                    let methods = *methods.get_or_insert_with(|| {
                        let mut set = MethodSet::default();
                        for method in class.info.methods.of(model) {
                            let name = Text::from(method.name);
                            set.set(name, MethodPlace { name, line: method.line });
                        }
                        self.out.add_methods(set)
                    });
                    let twin_key = twin.then(|| class_key(run, class.info));
                    self.out.at_mut(entry).impls.push(Implementation { class: name, twin_key, file: path, methods });
                }
            }
        }
        Ok(())
    }

    /// Hangs on each structural interface (every one of Go, a Python Protocol) the types that satisfy it: no type names it,
    /// one implements it by having each of its methods, of which it must declare one at least.
    fn match_shapes(&mut self) -> Res<()> {
        let is_open = |id: &InterfaceId| self.out.at(*id).structural && !self.out.at(*id).methods.is_empty();
        let open: Vec<InterfaceId> = self.out.rows().iter().map(|(_, id)| *id).filter(is_open).collect();
        if open.is_empty() {
            return Ok(());
        }
        let shapes = self.shapes();
        let shapes = shapes.rows();
        let by_method = by_method(shapes);
        let signatures = Signatures::new(self.cx.run);
        let mut made: Vec<Option<MethodSetId>> = vec![None; shapes.len()];
        for id in open {
            let methods = take(&mut self.out.at_mut(id).methods);
            let matched = self.matching(self.file_of(id), &methods, (shapes, &by_method), &signatures);
            self.out.at_mut(id).methods = methods;
            // No two shapes share a name and a file, so only a class that names the interface can be there already.
            let naming = self.out.at(id).impls.len();
            for at in matched? {
                let shape = &shapes[at].1;
                if self.out.at(id).impls[..naming].iter().any(|known| known.class == shape.name && known.file == shape.file) {
                    continue;
                }
                let methods = *made[at].get_or_insert_with(|| self.out.add_methods(shape.places()));
                self.out.at_mut(id).impls.push(Implementation { class: shape.name, twin_key: None, file: shape.file, methods });
            }
        }
        Ok(())
    }

    /// The places of the shapes that have all these methods of an interface. Only those that have its rarest one are looked
    /// at: a shape without it cannot match, and the list of a name keeps the order of the shapes.
    fn matching(
        &self,
        file: FileId,
        methods: &[InterfaceMethod],
        (shapes, by_method): (&[(ShapeKey, Shape)], &Places),
        signatures: &Signatures,
    ) -> Res<Vec<usize>> {
        let (cx, run) = (self.cx, self.cx.run);
        let language = run.language_of(file);
        // Beside the names and the numbers of parameters some languages (Go) demand the very signatures, and that a method which
        // is private to a package is of that package.
        let asked = run.ask(language);
        let strict = asked.structural_match();
        let having = |method: &InterfaceMethod| by_method.get(&method.name).map_or(&[][..], Vec::as_slice);
        let rarest = methods.iter().map(having).min_by_key(|places| places.len()).unwrap_or_default();
        let mut matched = Vec::new();
        for &at in rarest {
            let shape = &shapes[at].1;
            if !same_type_space(run, file, shape.file) {
                continue;
            }
            let same_package = dir_with_slash(run.path(file)) == dir_with_slash(run.path(shape.file));
            let mut every = true;
            for wanted in methods {
                every = match shape.methods.get(wanted.name) {
                    None => false,
                    Some(had) if wanted.arity.is_some() && wanted.arity != had.arity => false,
                    Some(had) => match &strict {
                        None => true,
                        Some(strict) => {
                            let compatible = match (&wanted.signature, &had.signature) {
                                (Some(want), Some(have)) => signatures.compatible(cx, (strict, language), want, have)?,
                                _ => true,
                            };
                            compatible && (same_package || !strict.package_private()?.is_some_and(|private| private(run.texts.get(wanted.name))))
                        }
                    },
                };
                if !every {
                    break;
                }
            }
            if every {
                matched.push(at);
            }
        }
        Ok(matched)
    }

    /// Where the methods of the types of a file are gathered: its folder where a type spans the files of one (Go's methods
    /// stand beside their struct in any file of the package), else the file.
    fn scope_of(&self, file: &FileAnalysis) -> Text {
        let (run, path) = (self.cx.run, self.cx.run.path(file.file_path));
        run.texts.keep(if types_span_files(run, file.language) { dir_with_slash(path) } else { path })
    }

    /// The types that some file uses by address, and those embedded in another: these pass their methods on through the
    /// receiver kind of the embedding.
    fn addressed(&self) -> NameSet {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let mut addressed = Vec::new();
        for file in &self.files {
            addressed.extend(file.addressed_types(model).unwrap_or_default().of(model).iter().map(|name| Text::from(*name)));
            for class in classes(cx, file) {
                addressed.extend(embedded(cx, class.info).iter().map(|name| run.texts.keep(bare_supertype_name(run.text(*name)))));
            }
        }
        addressed.into_iter().collect()
    }

    /// The types that are no interfaces, by where they are gathered and their name, with their own methods and those that the
    /// types embedded in them pass on.
    fn shapes(&self) -> NumberTable<ShapeKey, Shape> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let addressed = self.addressed();
        let mut shapes: NumberTable<ShapeKey, Shape> = NumberTable::default();
        let mut embeds: NumberTable<ShapeKey, (FileId, &[Str])> = NumberTable::default();
        for file in &self.files {
            let path = file.file_path;
            // Only a type used by its address has the methods of a pointer receiver.
            let stated = run.facts_for(file.language).and_then(|stated| stated.structural_match);
            let by_kind = stated.is_some_and(|held| held.of(model).receiver_kinds.is_some());
            let scope = self.scope_of(file);
            for Class { info, .. } in classes(cx, file).filter(|class| !is_interface(class.info)) {
                let name = run.class_name(info);
                let key = (scope, name);
                if shapes.get(key).is_none() {
                    shapes.set(key, Shape { name, file: path, methods: NumberTable::default() });
                }
                let Some(shape) = shapes.get_mut(key) else { continue };
                for method in info.methods.of(model) {
                    let held = by_kind && method.pointer_receiver(model).is_some() && !addressed.contains(name);
                    if held || shape.methods.get(Text::from(method.name)).is_some() {
                        continue;
                    }
                    let signature = Some(signature_of(run, method, info, path));
                    shape.methods.set(Text::from(method.name), ShapeMethod { line: method.line, arity: Some(method.params.len() as u32), signature });
                }
                let embedded = embedded(cx, info);
                if !embedded.is_empty() {
                    embeds.set(key, (path, embedded));
                }
            }
        }
        let mut by_name = Places::default();
        for (at, (_, shape)) in shapes.rows().iter().enumerate() {
            by_name.entry(shape.name).or_default().push(at);
        }
        // Two levels of embedding (`web.CRUDable` in `ProjectUser` gives it `ReadOne`).
        for _ in 0..2 {
            for (key, (file, embedded)) in embeds.rows() {
                for name in *embedded {
                    for (name, method) in self.promoted((shapes.rows(), &by_name), *key, *file, Text::from(*name)) {
                        if let Some(shape) = shapes.get_mut(*key).filter(|shape| shape.methods.get(name).is_none()) {
                            shape.methods.set(name, method);
                        }
                    }
                }
            }
        }
        shapes
    }

    /// The methods that the type of the key gets from the type of the name in it: those of the one interface of the name,
    /// else of the one other type of it.
    fn promoted(&self, (shapes, by_name): (&[(ShapeKey, Shape)], &Places), key: ShapeKey, file: FileId, name: Text) -> Vec<(Text, ShapeMethod)> {
        let run = self.cx.run;
        let mut interfaces = self.seen_by(file, name);
        if let Some(one) = interfaces.next().filter(|_| interfaces.next().is_none()) {
            let method = |method: &InterfaceMethod| ShapeMethod { line: method.line, arity: method.arity, signature: method.signature.clone() };
            return self.out.at(one).methods.iter().map(|own| (own.name, method(own))).collect();
        }
        let named = by_name.get(&name).into_iter().flatten().map(|at| &shapes[*at]);
        let others = named.filter(|(other, shape)| *other != key && same_type_space(run, file, shape.file));
        match others.collect::<Vec<_>>()[..] {
            [(_, one)] => one.methods.rows().to_vec(),
            _ => Vec::new(),
        }
    }
}

/// Where the methods of a type are gathered, and its name.
type ShapeKey = (Text, Text);

/// Where the shapes of a name stand, in their order.
type Places = NumberMap<Text, Vec<usize>>;

/// The shapes that have a method of the name.
fn by_method(shapes: &[(ShapeKey, Shape)]) -> Places {
    let mut places = Places::default();
    for (at, (_, shape)) in shapes.iter().enumerate() {
        for (name, _) in shape.methods.rows() {
            places.entry(*name).or_default().push(at);
        }
    }
    places
}

/// A type that is no interface, by the methods it has.
struct Shape {
    name: Text,
    /// The first file that declares it.
    file: FileId,
    methods: NumberTable<Text, ShapeMethod>,
}

#[derive(Clone)]
struct ShapeMethod {
    line: u32,
    arity: Option<u32>,
    signature: Option<MethodSignature>,
}

impl Shape {
    fn places(&self) -> MethodSet {
        let mut places = MethodSet::default();
        for (name, method) in self.methods.rows() {
            places.set(*name, MethodPlace { name: *name, line: method.line });
        }
        places
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, fields, function, list, with_run, Given};
    use link_api::{Hooks, ImportedDirectory, NamedType, Package, StructuralMatch, TypePlace};
    use std::borrow::Cow;

    /// The table in short: of each interface its key and file, `~` where it is structural, its methods (`+` for one of
    /// another interface), what implements it with the number of its methods, and after `^` what extends it.
    fn table(cx: Cx) -> Vec<String> {
        let made = interfaces(cx).unwrap();
        let text = |name: Text| cx.run.texts.get(name);
        let row = |((file, key), id): &((FileId, Text), InterfaceId)| {
            let entry = made.at(*id);
            let mut row = format!("{} {}{}:", cx.run.path(*file), text(*key), if entry.structural { "~" } else { "" });
            for method in &entry.methods {
                row += &format!(" {}{}", if method.inherited { "+" } else { "" }, text(method.name));
            }
            for one in &entry.impls {
                row += &format!(" | {} {} {}", cx.run.path(one.file), text(one.twin_key.unwrap_or(one.class)), made.methods(one.methods).len());
            }
            for by in &entry.extended_by {
                row += &format!(" ^ {} {}", cx.run.path(made.at(*by).file), text(made.at(*by).name));
            }
            if let Some(over) = entry.over {
                row += &format!(" = {} {}", cx.run.path(over.file), text(over.name));
            }
            row
        };
        made.rows().iter().map(row).collect()
    }

    fn table_of(language: &str, stated: &str, files: &[(&str, &str)]) -> Vec<String> {
        with_run(Given { language, stated, files, ..Given::default() }, table)
    }

    /// A class of the kind with methods of these names, without parameters.
    fn of_kind(kind: &str, name: &str, line: u32, methods: &[&str], more: &str) -> String {
        let methods: Vec<String> = methods.iter().map(|name| function(name, [line, line], "")).collect();
        class(name, [line, line + 5], &methods, &fields(&[&format!(r#""kind":"{kind}""#), more]))
    }

    fn structural(name: &str, line: u32, methods: &[&str], embeds: &str) -> String {
        of_kind("interface", name, line, methods, &fields(&[r#""structural":true"#, embeds]))
    }

    fn classes_of(rows: &[String]) -> String {
        list("classes", rows)
    }

    #[test]
    fn a_class_hangs_on_what_it_implements_and_what_it_extends() {
        let league = classes_of(&[
            of_kind("interface", "Side", 1, &["play", "rest"], ""),
            of_kind("interface", "HomeSide", 10, &[], r#""implements":["Side"],"extends":"HomeSide""#),
            of_kind("class", "Club", 20, &["play", "sign", "play"], r#""extends":"Side","implements":["Kit","HomeSide<Cup>"]"#),
            of_kind("class", "Fan", 30, &[], r#""extends":"Club""#),
        ]);
        let made = table_of("csharp", "", &[("league.cs", &league), ("empty.cs", "")]);
        assert_eq!(made, ["league.cs Side: play rest | league.cs Club 2 ^ league.cs HomeSide", "league.cs HomeSide: | league.cs Club 2"]);
    }

    #[test]
    fn of_several_interfaces_the_nearest_is_meant() {
        let side = classes_of(&[of_kind("interface", "Side", 1, &[], "")]);
        let club = of_kind("class", "Club", 20, &[], r#""implements":["Side"]"#);
        let own = classes_of(&[club.clone(), of_kind("interface", "Side", 1, &[], "")]);
        let plain = classes_of(&[club]);
        let made = |files: &[(&str, &str)]| table_of("java", "", files).into_iter().filter(|row| row.contains('|')).collect::<Vec<_>>();
        assert_eq!(
            made(&[("home/a/Side.java", &side), ("away/Side.java", &side), ("home/b/Club.java", &plain)]),
            ["home/a/Side.java Side: | home/b/Club.java Club 0"]
        );
        assert_eq!(made(&[("home/Side.java", &side), ("away/Side.java", &side), ("Club.java", &plain)]), [""; 0], "a tie");
        assert_eq!(made(&[("home/Side.java", &side), ("home/Club.java", &own)]), ["home/Club.java Side: | home/Club.java Club 0"]);
        assert_eq!(made(&[("home/Side", &side), ("home/Club.java", &plain)]), ["home/Side Side: | home/Club.java Club 0"]);
        assert_eq!(made(&[("home/Club.java", &plain)]), [""; 0]);
        // Of two that one file declares the later stands for the file.
        let two = classes_of(&[of_kind("interface", "Side", 1, &[], r#""owner":"Cup""#), of_kind("interface", "Side", 9, &[], "")]);
        assert_eq!(made(&[("home/Side.java", &two), ("Club.java", &plain)]).len(), 1);
    }

    #[test]
    fn the_language_of_the_class_goes_before_the_nearest() {
        let side = r#"{"filePath":"PATH","language":"LANG","classes":[{"name":"Side","line":1,"endLine":2,"kind":"interface"}]}"#;
        let side = |path: &str, language: &str| side.replace("PATH", path).replace("LANG", language);
        let club = r#"{"filePath":"b/Club.kt","language":"kotlin","classes":[{"name":"Club","line":1,"endLine":2,"kind":"class","implements":["Side"]}]}"#;
        let made = |files: &[String]| {
            let shared = r#""familyOfExtension":{"java":"jvm","kt":"jvm"}"#;
            crate::tests::with_hooks(&format!("[{}]", files.join(",")), [shared, "[]"], crate::tests::NO_FACTS, &Hooks::NONE, |run| {
                let mut building = crate::tables::Building::make(run, &mut ());
                building.caches = crate::Caches::new(run);
                table(building.cx()).into_iter().filter(|row| row.contains('|')).collect::<Vec<_>>()
            })
        };
        let rows = made(&[side("b/Side.java", "java"), side("a/Side.kt", "kotlin"), club.to_string()]);
        assert_eq!(rows, ["a/Side.kt Side: | b/Club.kt Club 0"]);
        let rows = made(&[side("b/Side.java", "java"), side("a/Side.java", "java"), club.to_string()]);
        assert_eq!(rows, ["b/Side.java Side: | b/Club.kt Club 0"], "none in its language");
    }

    #[test]
    fn a_path_in_front_of_the_name_pins_the_file() {
        let side = |package: &str| format!(r#""packageName":"{package}",{}"#, classes_of(&[of_kind("interface", "Side", 1, &[], "")]));
        let (home, away) = (side("com.example.home"), side("com.example.away"));
        let made = |written: &str| {
            let club =
                format!(r#""packageName":"com.example.home",{}"#, classes_of(&[of_kind("class", "Club", 1, &[], &format!(r#""implements":["{written}"]"#))]));
            table_of("java", "", &[("home/Side.java", &home), ("away/Side.java", &away), ("home/Club.java", &club)])
        };
        assert_eq!(made("com.example.away.Side"), ["home/Side.java Side:", "away/Side.java Side: | home/Club.java Club 0"]);
        assert_eq!(made("Side"), ["home/Side.java Side: | home/Club.java Club 0", "away/Side.java Side:"]);
        assert_eq!(made("org.vendor.Side"), ["home/Side.java Side:", "away/Side.java Side:"], "of a library");
    }

    #[test]
    fn the_number_of_type_arguments_tells_two_interfaces() {
        let made = |written: &str| {
            let rows = [
                of_kind("interface", "Side", 1, &[], ""),
                of_kind("interface", "Side", 10, &[], r#""typeParameters":["T"]"#),
                of_kind("class", "Side", 20, &[], r#""typeParameters":["A","B"]"#),
                of_kind("class", "Club", 30, &[], &format!(r#""implements":["{written}"]"#)),
            ];
            table_of("csharp", r#""typeParameterCountNamesClass":true"#, &[("cup.cs", &format!(r#""packageName":"Cup",{}"#, classes_of(&rows)))])
        };
        assert_eq!(made("Side"), ["cup.cs Side@L1: | cup.cs Club 0", "cup.cs Side@L10:"]);
        assert_eq!(made("Side<Kit>"), ["cup.cs Side@L1:", "cup.cs Side@L10: | cup.cs Club 0"]);
        assert_eq!(made("Side<Kit, Cup>"), ["cup.cs Side@L1:", "cup.cs Side@L10:"], "a class has it");
    }

    #[test]
    fn two_scopes_of_a_file_have_an_interface_each() {
        let made = |heir: &str| {
            let rows = [
                class("Home", [1, 9], &[], ""),
                class("Side", [2, 3], &[], r#""kind":"interface","owner":"Home""#),
                class("Kit", [4, 5], &[], r#""owner":"Home""#),
                class("Away", [11, 19], &[], ""),
                class("Side", [12, 13], &[], r#""kind":"interface","owner":"Away""#),
                class("Kit", [14, 15], &[], &fields(&[r#""owner":"Away""#, heir])),
                class("Fan", [21, 22], &[], r#""implements":["Side"]"#),
            ];
            table_of("python", r#""nestedClassesAreMembers":{"ownHeads":[]}"#, &[("cup.py", &classes_of(&rows))])
        };
        assert_eq!(made(""), ["cup.py Side@L2:", "cup.py Side@L12:"], "nothing names one of the two");
        assert_eq!(made(r#""implements":["Side"]"#), ["cup.py Side@L2:", "cup.py Side@L12: | cup.py Kit@L14 0"], "in the class around it");
        assert_eq!(made(r#""implements":["Home.Side"]"#), ["cup.py Side@L2: | cup.py Kit@L14 0", "cup.py Side@L12:"]);
    }

    #[test]
    fn an_interface_built_from_others_has_their_methods() {
        let made = |rows: &[String]| table_of("go", "", &[("cup.go", &classes_of(rows))]);
        let kit = structural("Kit", 1, &["wash", "fold"], "");
        let club = |embeds: &str| structural("Club", 10, &["play", "fold"], &format!(r#""embeds":[{embeds}]"#));
        assert_eq!(made(&[club(r#""Kit""#), kit.clone()]), ["cup.go Club~: play fold +wash", "cup.go Kit~: wash fold"]);
        // Through another one, whichever comes first.
        let cup = structural("Cup", 20, &[], r#""embeds":["Club"]"#);
        assert_eq!(made(&[cup.clone(), club(r#""web.Kit""#), kit.clone()])[0], "cup.go Cup~: +play +fold +wash");
        // Methods that came before the one that is not known stay.
        assert_eq!(made(&[club(r#""Kit","Vendor""#), kit.clone()])[0], "cup.go Club: play fold +wash");
        assert_eq!(made(&[cup, club(r#""Vendor""#)]), ["cup.go Cup:", "cup.go Club: play fold"]);
        assert_eq!(made(&[club(r#""Kit""#), of_kind("interface", "Kit", 1, &["wash"], "")])[0], "cup.go Club: play fold", "that one is not structural");
        // A circle.
        let back = structural("Kit", 1, &["wash"], r#""embeds":["Club"]"#);
        assert_eq!(made(&[club(r#""Kit""#), back]), ["cup.go Club: play fold", "cup.go Kit: wash"]);
        assert_eq!(made(&[club(r#""Club""#)]), ["cup.go Club: play fold"], "itself is no other one");
        // Two of the name.
        let (one, two) = (classes_of(&[club(r#""Kit""#)]), classes_of(&[kit]));
        assert_eq!(table_of("go", "", &[("cup.go", &one), ("a/kit.go", &two), ("b/kit.go", &two)])[0], "cup.go Club: play fold");
    }

    #[test]
    fn a_defined_type_has_the_methods_of_the_interface_under_it() {
        let over = |name: &str, line: u32, under: &str| of_kind("type", name, line, &[], &format!(r#""definedOver":"{under}""#));
        let whistle = structural("Whistle", 1, &["blow"], "");
        let rows = [
            over("Fourth", 40, "Referee"),
            over("Referee", 10, "Whistle"),
            over("Whistle", 20, "Referee"),
            over("Kit", 30, "Vendor"),
            over("None", 50, ""),
            whistle.clone(),
        ];
        let made = table_of("go", "", &[("cup.go", &classes_of(&rows))]);
        assert_eq!(made, ["cup.go Whistle~: blow", "cup.go Referee~: +blow = cup.go Whistle", "cup.go Fourth~: +blow = cup.go Referee"]);
        // One without methods is no interface to stand over, and between two that lie as near none is meant.
        let empty = classes_of(&[structural("Whistle", 1, &[], ""), over("Referee", 10, "Whistle")]);
        assert_eq!(table_of("go", "", &[("cup.go", &empty)]), ["cup.go Whistle~:"]);
        let (one, two) = (classes_of(&[over("Referee", 10, "Whistle")]), classes_of(&[whistle]));
        assert_eq!(table_of("go", "", &[("cup.go", &one), ("a/w.go", &two), ("b/w.go", &two)]).len(), 2);
    }

    #[test]
    fn a_type_with_every_method_satisfies_a_structural_interface() {
        let takes = |name: &str, params: u32| function(name, [1, 1], &list("params", &vec![r#"{"name":"it"}"#.to_string(); params as usize]));
        let type_of = |name: &str, methods: &[String], more: &str| class(name, [1, 2], methods, more);
        let side = type_of("Side", &[takes("play", 1), takes("rest", 0)], r#""kind":"interface","structural":true"#);
        let rows = [
            side,
            type_of("Empty", &[], r#""kind":"interface","structural":true"#),
            type_of("Club", &[takes("rest", 0), takes("play", 1), takes("sign", 3)], ""),
            type_of("Heir", &[takes("rest", 0), takes("play", 1)], r#""implements":["Side"]"#),
            type_of("Fan", &[takes("rest", 0), takes("play", 2)], ""),
            type_of("Kit", &[takes("rest", 0)], ""),
            type_of("Cup", &[], ""),
        ];
        let files = [("cup.py", classes_of(&rows)), ("side", classes_of(&[type_of("Bus", &[takes("rest", 0), takes("play", 1)], "")]))];
        let files = files.each_ref().map(|(path, holds)| (*path, holds.as_str()));
        let made = table_of("python", "", &files);
        assert_eq!(made, ["cup.py Side~: play rest | cup.py Heir 2 | cup.py Club 3 | side Bus 2", "cup.py Empty~:"]);
    }

    #[test]
    fn the_methods_of_a_type_are_gathered_where_the_type_reaches() {
        let side = classes_of(&[structural("Side", 1, &["play", "rest"], "")]);
        let half = |method: &str| classes_of(&[of_kind("class", "Club", 1, &[method], "")]);
        let files = [("side.go", side.as_str()), ("cup/a.go", &half("play")), ("cup/b.go", &half("rest")), ("other/b.go", &half("rest"))];
        assert_eq!(table_of("go", r#""typesSpanFiles":true"#, &files), ["side.go Side~: play rest | cup/a.go Club 2"]);
        assert_eq!(table_of("go", "", &files), ["side.go Side~: play rest"]);
    }

    #[test]
    fn a_pointer_receiver_asks_for_a_type_used_by_address() {
        let play = [function("play", [1, 1], r#""pointerReceiver":true"#)];
        let made = |stated: &str, more: &str, others: &[String]| {
            let rows = [&[structural("Side", 1, &["play"], ""), class("Club", [1, 2], &play, "")], others].concat();
            let file = fields(&[&classes_of(&rows), more]);
            with_run(Given { stated, hooks: &SHAPES, files: &[("cup.go", &file)], ..Given::default() }, table).remove(0)
        };
        let by_kind = r#""structuralMatch":{"receiverKinds":true}"#;
        let (with, without) = ("cup.go Side~: play | cup.go Club 1", "cup.go Side~: play");
        assert_eq!(made("", "", &[]), with, "no language of receiver kinds");
        assert_eq!(made(by_kind, "", &[]), without);
        assert_eq!(made(by_kind, r#""addressedTypes":["Club"]"#, &[]), with);
        let holder = class("Cup", [5, 6], &[], r#""embeds":["league.Club"]"#);
        assert_eq!(made(by_kind, "", &[holder]), with, "embedded, by its bare name");
    }

    #[test]
    fn an_embedded_type_passes_its_methods_on() {
        let embeds = |name: &str, line: u32, methods: &[&str], of: &str| of_kind("class", name, line, methods, &format!(r#""embeds":["{of}"]"#));
        let side = structural("Side", 1, &["play"], "");
        let made = |rows: &[String]| table_of("go", "", &[("cup.go", &classes_of(rows))]).remove(0);
        // One round of the two goes down the list, so this chain of three is known after the second.
        let chain = [side.clone(), embeds("Cup", 30, &[], "Club"), embeds("Club", 20, &[], "Kit"), of_kind("class", "Kit", 10, &["play"], "")];
        assert_eq!(made(&chain), "cup.go Side~: play | cup.go Cup 1 | cup.go Club 1 | cup.go Kit 1");
        // The one interface of the name goes before the types of it.
        let named = [side.clone(), embeds("Club", 20, &["sign"], "Side")];
        assert_eq!(made(&named), "cup.go Side~: play | cup.go Club 2");
        // Two other types of the name, and the type itself.
        let kits = classes_of(&[of_kind("class", "Kit", 10, &["play"], "")]);
        let club = classes_of(&[side.clone(), embeds("Club", 20, &[], "Kit")]);
        let both = table_of("go", "", &[("cup.go", &club), ("a.go", &kits), ("b.go", &kits)]).remove(0);
        assert_eq!(both, "cup.go Side~: play | a.go Kit 1 | b.go Kit 1");
        assert_eq!(made(&[side, embeds("Kit", 20, &[], "Kit")]), "cup.go Side~: play");
    }

    fn type_key(written: Option<&str>, place: TypePlace) -> Option<Cow<'_, str>> {
        let written = written?;
        let bare = written.rsplit('.').next().unwrap_or(written);
        (written != "T").then(|| if place == TypePlace::Result { bare.trim_start_matches('*').into() } else { bare.into() })
    }

    fn type_names(written: &str) -> Vec<NamedType> {
        let (qualifier, name) = written.rsplit_once('.').map_or((None, written), |(qualifier, name)| (Some(qualifier.to_string()), name));
        vec![NamedType { name: name.trim_start_matches('*').to_string(), qualifier }]
    }

    fn package_private(name: &str) -> bool {
        name.starts_with(char::is_lowercase)
    }

    fn directory(_: &str, source: &str, _: &[&Package], known: &dyn Fn(&str) -> bool) -> ImportedDirectory {
        if known(source) {
            ImportedDirectory::At(source.to_string())
        } else {
            ImportedDirectory::Outside
        }
    }

    static SHAPES: Hooks = Hooks {
        structural_match: &StructuralMatch { type_key: Some(type_key), type_names: Some(type_names), package_private: Some(package_private) },
        package_directory: Some(directory),
        ..Hooks::NONE
    };
    const NAMES_TYPES: &str = r#""structuralMatch":{"namesTypes":true},"has":{"packageDirectory":true}"#;

    /// A method with one parameter and a result of these types.
    fn typed(name: &str, param: &str, result: &str) -> String {
        function(name, [1, 1], &format!(r#""params":[{{"name":"it","type":{param}}}],"returnType":{result}"#))
    }

    /// Whether a type of the file `there` satisfies the interface `side/side.go`.
    fn satisfies(stated: &str, want: (&str, &str), have: (&str, &str, &str), others: &[(&str, &str)]) -> bool {
        let side = class("Side", [1, 2], &[want.0.to_string()], r#""kind":"interface","structural":true"#);
        let side = fields(&[&classes_of(&[side]), want.1]);
        let club = fields(&[&classes_of(&[class("Club", [1, 2], &[have.1.to_string()], "")]), have.2]);
        let files = [&[("side/side.go", side.as_str()), (have.0, &club)], others].concat();
        with_run(Given { stated, hooks: &SHAPES, files: &files, ..Given::default() }, table).remove(0).contains('|')
    }

    #[test]
    fn a_strict_language_compares_the_types_and_keeps_private_methods_apart() {
        let strict = r#""structuralMatch":{}"#;
        let play = typed("Play", r#""Cup""#, r#""Kit""#);
        let against = |method: String| satisfies(strict, (&play, ""), ("cup/cup.go", &method, ""), &[]);
        assert!(against(typed("Play", r#""home.Cup""#, r#""*Kit""#)), "what the key drops");
        assert!(!against(typed("Play", r#""*Cup""#, r#""Kit""#)));
        assert!(!against(typed("Play", r#""Cup""#, r#""Cup""#)));
        assert!(against(typed("Play", "null", r#""T""#)), "a type without a key decides nothing");
        assert!(satisfies("", (&play, ""), ("cup/cup.go", &typed("Play", r#""Kit""#, "null"), ""), &[]), "a language that is not strict");
        let hidden = typed("play", "null", "null");
        assert!(!satisfies(strict, (&hidden, ""), ("cup/cup.go", &hidden, ""), &[]));
        assert!(satisfies(strict, (&hidden, ""), ("side/cup.go", &hidden, ""), &[]), "of one package");
        assert!(satisfies("", (&hidden, ""), ("cup/cup.go", &hidden, ""), &[]));
    }

    #[test]
    fn a_name_is_one_type_where_it_means_one_package() {
        let kit = classes_of(&[class("Kit", [1, 2], &[], "")]);
        let alias = r#""typeAliases":[{"name":"Kit","type":"pb.Kit","line":1}]"#;
        let import = |source: &str, more: &str| format!(r#""imports":[{}]"#, fields(&[&format!(r#"{{"source":"{source}","specifiers":["pb"]{more}}}"#)]));
        let others = [
            ("pb/kit.go", kit.as_str()),
            ("copy/pb/kit.go", &kit),
            ("cup/kit.go", &kit),
            ("side/kit.go", &kit),
            ("alias/kit.go", &kit),
            ("alias/pb.go", alias),
        ];
        let play = |written: &str| typed("Play", &format!(r#""{written}""#), "null");
        let same = |want: (&str, &str), have: (&str, &str)| satisfies(NAMES_TYPES, (&play(want.0), want.1), ("cup/cup.go", &play(have.0), have.1), &others);
        let (pb, copy) = (import("pb", ""), import("copy/pb", ""));
        assert!(same(("pb.Kit", &pb), ("pb.Kit", &pb)));
        assert!(!same(("pb.Kit", &pb), ("pb.Kit", &copy)));
        assert!(!same(("Kit", ""), ("Kit", "")), "each the one of its own package");
        assert!(!same(("Kit", ""), ("pb.Kit", &pb)));
        // What says nothing: an import of nothing in the project, a qualifier that no import has, a name that the package does
        // not declare, one that it declares as an alias, and a type parameter.
        assert!(same(("Kit", ""), ("pb.Kit", &import("vendor", ""))));
        assert!(same(("Kit", ""), ("pb.Kit", "")));
        assert!(same(("string", ""), ("string", "")));
        assert!(same(("Kit", ""), ("pb.Kit", &import("alias", ""))));
        let generic = function("Play", [1, 1], r#""params":[{"name":"it","type":"Kit"}],"typeParameterNames":["Kit"]"#);
        assert!(satisfies(NAMES_TYPES, (&generic, ""), ("cup/cup.go", &play("Kit"), ""), &others));
        // A package whose members the file has in scope, before the file's own one.
        let in_scope = |source: &str| import(source, r#","inScope":{}"#);
        assert!(same(("Kit", &in_scope("pb")), ("pb.Kit", &pb)));
        assert!(same(("Kit", &in_scope("cup")), ("Kit", "")));
        assert!(!same(("Kit", &in_scope("alias")), ("pb.Kit", &pb)), "that one does not declare it: the own package");
        assert!(same(("Kit", &in_scope("vendor")), ("pb.Kit", &pb)), "it may declare it");
        assert!(same(("pb.Kit", &in_scope("pb")), ("Kit", "")), "no name of a qualifier");
        // The folder of the project itself is no package that the file has in scope: its own one is asked.
        let of_root = [&others[..], &[("kit.go", kit.as_str())]].concat();
        assert!(!satisfies(NAMES_TYPES, (&play("Kit"), &in_scope("")), ("cup.go", &play("Kit"), ""), &of_root));
        assert!(satisfies(NAMES_TYPES, (&play("pb.Kit"), &import("", "")), ("cup.go", &play("Kit"), ""), &of_root), "a qualifier names it");
        // A language whose signatures do not name the types compares the keys alone.
        let keys_alone = r#""structuralMatch":{},"has":{"packageDirectory":true}"#;
        assert!(satisfies(keys_alone, (&play("Kit"), ""), ("cup/cup.go", &play("Kit"), ""), &others));
        assert!(satisfies(NAMES_TYPES, (&play("Kit"), ""), ("side/cup.go", &play("pb.Kit"), &pb), &others), "of one directory");
    }

    #[test]
    fn the_parameters_of_a_class_are_in_scope_in_its_methods() {
        let of = |more: &str| {
            with_run(
                Given {
                    files: &[("cup.go", &classes_of(&[class("Club", [1, 2], &[function("play", [1, 1], r#""typeParameterNames":["K"]"#)], more)]))],
                    ..Given::default()
                },
                |cx| {
                    let file = cx.run.analysis(cx.file_of("cup.go"));
                    let class = &file.classes.of(cx.run.model())[0];
                    let made = signature_of(cx.run, &class.methods.of(cx.run.model())[0], class, file.file_path);
                    made.type_parameters.iter().map(|name| cx.run.texts.get(*name).to_string()).collect::<Vec<_>>()
                },
            )
        };
        assert_eq!(of(r#""typeParameters":["T"]"#), ["T", "K"]);
        assert_eq!(of(r#""typeParameters":["T"],"typeParameterNames":["V"]"#), ["V", "K"]);
        assert_eq!(of(r#""typeParameters":["T"],"typeParameterNames":[]"#), ["K"]);
    }
}
