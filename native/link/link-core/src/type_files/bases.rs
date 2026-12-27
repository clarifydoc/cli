//! The class that a written base means, and the line of bases above a class.

use crate::context::Told;
use crate::lookup::pick::path_to;
use crate::tables::{add_supertype_names, bare_class_name, bare_supertype_name, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::{NumberTable, Text};
use model::{says, ClassInfo, FileId, Id};
use std::rc::Rc;

/// The longest line of bases that is followed.
pub(crate) const MAX_BASE_DEPTH: usize = 8;

impl<'m> Cx<'_, 'm> {
    /// The class with the written number of type arguments, where the class of the file has namesakes with others
    /// (`arityTwin`). `line` is in the file `source`, which writes it.
    // port: src/core/symbol-linker.ts#arityTwin@4967ef912f49
    pub(crate) fn arity_twin(self, source: FileId, line: Option<u32>, written: Option<&str>, file: FileId, class: Text) -> Res<Option<TypeRef>> {
        let twins = &self.tables.arity_twins;
        if !twins.has(class)? {
            return Ok(None);
        }
        twins.named(self, class, file, written, Some((source, line)))
    }

    /// The class of the file by the key of the twin that `written` means, its last name as `spelled` there; the name itself
    /// where the file declares it once or nothing says which.
    // port: src/core/symbol-linker.ts#twinNameAsWritten@25e21c87f5fd
    fn twin_name_as_written(self, at: (FileId, Option<u32>), written: Option<&str>, class: TypeRef, spelled: Text, header: Option<Id<ClassInfo>>) -> Res<Text> {
        if !self.twins(class.file).has(class.name) {
            return Ok(class.name);
        }
        let (run, model) = (self.run, self.run.model());
        let written: Vec<Text> = path_to(written, run.texts.get(spelled))?.into_iter().map(|name| run.texts.keep(name)).collect();
        // The header is a class of the file that writes the name; two classes of two files are never one.
        let header = header.and_then(|header| self.place_among(at.0, header));
        let Some(twin) = self.twin_as_written(at, &written, class, header)? else { return Ok(class.name) };
        if class.file == at.0 && header == Some(twin) {
            return Ok(class.name);
        }
        Ok(self.twins(class.file).class_key_in(run, &run.analysis(class.file).classes.of(model)[twin as usize]))
    }

    /// The place of the class among those of the file.
    fn place_among(self, file: FileId, class: Id<ClassInfo>) -> Option<u32> {
        let classes = self.run.analysis(file).classes;
        classes.ids().position(|other| other == class).map(|at| at as u32)
    }

    /// The names that a class inherits, through the whole project: each base in the file that declares it, once per class.
    // port: src/core/symbol-linker.ts#inheritedNames@482f3d2820bf
    pub(crate) fn inherited_names(self, file: FileId, class: u32) -> Res<Rc<[Text]>> {
        let (run, model) = (self.run, self.run.model());
        let Some(start) = run.analysis(file).classes.id(class) else { return Ok(Rc::from([])) };
        // The names that a class has found so far answer a question inside its own answer in the TypeScript.
        self.caches.type_files.inherited.get_or_try(start, || {
            let found = self.caches.type_files.inherited_open.ask(start, || {
                let mut names = NumberTable::default();
                add_supertype_names(run, &mut names, (file, start.of(model)), |name, by| {
                    let Some(file) = self.type_file_for(name, by, project_of(run, by), name)? else { return Ok(Vec::new()) };
                    let class = self.class_of(TypeRef { name, file });
                    Ok(class.map(|class| (file, class.of(model))).into_iter().collect())
                })?;
                Ok(names.rows().iter().map(|(name, ())| *name).collect())
            });
            found.unwrap_or_else(|| outside!(8402))
        })
    }

    /// The declaration that a written type means, where the look-up by name found the class of the file: the one with its
    /// number of type arguments, else the twin that its path or its place names, else the class that was found.
    // port: src/core/symbol-linker.ts#classAsWritten@1443594303ef
    pub(crate) fn class_as_written(
        self,
        at: (FileId, Option<u32>),
        written: Option<&str>,
        class: TypeRef,
        spelled: Text,
        header: Option<Id<ClassInfo>>,
    ) -> Res<TypeRef> {
        if let Some(twin) = self.arity_twin(at.0, at.1, written, class.file, class.name)? {
            return Ok(twin);
        }
        Ok(TypeRef { name: self.twin_name_as_written(at, written, class, spelled, header)?, file: class.file })
    }

    /// The base that the header of the class `name` of the file writes, of those that are called so in the file of `base`
    /// (`baseAsWritten`).
    // port: src/core/symbol-linker.ts#baseAsWritten@d46bd82753e0
    pub(crate) fn base_as_written(self, file: FileId, name: Text, written: Option<&str>, base: TypeRef) -> Res<TypeRef> {
        let header = written.filter(|written| !written.is_empty()).and_then(|_| self.class_of(TypeRef { name, file }));
        let Some(header) = header else { return Ok(base) };
        self.class_as_written((file, Some(header.of(self.run.model()).line)), written, base, base.name, Some(header))
    }

    /// The supertype that a class of the file writes through its package or namespace (`extends com.example.league.Club`).
    /// [`Told::Nothing`] is a library's.
    // port: src/core/symbol-linker.ts#writtenSupertype@5a8632499138
    pub(super) fn written_supertype(self, written: &str, file: FileId, class: Option<Id<ClassInfo>>) -> Res<Told<TypeRef>> {
        let found = match self.tables.supertypes.file_of(self, file, class, written)? {
            Told::Is(found) => found,
            Told::Nothing => return Ok(Told::Nothing),
            Told::Unsaid => return Ok(Told::Unsaid),
        };
        let leaf = TypeRef { name: self.run.texts.keep(bare_supertype_name(written)), file: found };
        let Some(header) = class else { return Ok(Told::Is(leaf)) };
        let line = header.of(self.run.model()).line;
        self.class_as_written((file, Some(line)), Some(written), leaf, leaf.name, Some(header)).map(Told::Is)
    }

    /// The base as the class of the file writes it, for a part that names none the one another part states (`statedBase`).
    /// [`Told::Nothing`] is a declared class without a base, [`Told::Unsaid`] no word on it.
    // port: src/core/symbol-linker.ts#statedBase@8ebb342dd547
    pub(crate) fn stated_base(self, name: Text, file: FileId) -> Res<Told<Text>> {
        let model = self.run.model();
        let Some(id) = self.class_of(TypeRef { name, file }) else { return Ok(Told::Unsaid) };
        let class = id.of(model);
        if !crate::classes::declaration::is_type_part(self.run, class) || says(class.extends) {
            return Ok(class.extends.map_or(Told::Nothing, |base| Told::Is(base.into())));
        }
        let stating = |parts: &[Id<ClassInfo>]| {
            let mut parts = parts.iter().map(|part| part.of(model));
            parts.find(|part| says(part.extends) && crate::classes::declaration::namespace_holds(self.run, class, part)).and_then(|part| part.extends)
        };
        let stated = match stating(&self.type_parts_here(file, name)?) {
            Some(base) => Some(base),
            None => stating(&self.type_parts_of(id, file)?),
        };
        Ok(stated.map_or(Told::Unsaid, |base| Told::Is(base.into())))
    }

    /// The class `base` that the class `name` of the file states as a supertype, under the name its own file declares: for
    /// `import { Engine as Motor }` it is the module's `Engine`. `written` is the supertype as the header has it, and `or_else`
    /// finds the file of a name that no import binds and the look-up leaves open. `None` outside the project.
    // port: src/core/symbol-linker.ts#locateBase@06c0841674d2
    pub(crate) fn locate_base(
        self,
        name: Text,
        file: FileId,
        written: Option<&str>,
        base: Text,
        or_else: Option<&dyn Fn(Text) -> Res<Option<FileId>>>,
    ) -> Res<Option<TypeRef>> {
        let project = project_of(self.run, file);
        let (found, at) = match self.imported_type_ref(base, file, project)? {
            Some(imported) => imported,
            None => match (self.locate_class(base, file, project)?, or_else) {
                (None, Some(or_else)) => (base, or_else(base)?),
                (at, _) => (base, at),
            },
        };
        let Some(at) = at else { return Ok(None) };
        self.base_as_written(file, name, written, TypeRef { name: found, file: at }).map(Some)
    }

    /// A class and the classes that it extends, the nearest first.
    // port: src/core/symbol-linker.ts#baseChain@6944033c0421
    pub(crate) fn base_chain(self, class: TypeRef) -> Res<Vec<TypeRef>> {
        let mut chain = Vec::new();
        let mut next = Some(class);
        while let Some(class) = next.filter(|class| chain.len() < MAX_BASE_DEPTH && !chain.contains(class)) {
            chain.push(class);
            let stated = match self.stated_base(class.name, class.file)? {
                Told::Is(stated) if stated != Text::EMPTY => self.run.texts.get(stated),
                _ => break,
            };
            next = match self.class_by_path(stated, class.file, Some(class.name))? {
                Told::Is(nested) => Some(nested),
                Told::Nothing => None,
                Told::Unsaid => match bare_class_name(stated) {
                    "" => None,
                    written => self.locate_base(class.name, class.file, Some(stated), self.run.texts.keep(written), None)?,
                },
            };
        }
        Ok(chain)
    }

    /// The order in which a class with several bases looks its members up (C3): the class, then its bases merged, so that each
    /// comes before its own bases and the declared order is kept. Bases outside the project are left out. `None` where the
    /// classes have no order that holds. `below` are the classes that lead here.
    // port: src/core/symbol-linker.ts#methodResolutionOrder@e238fa87a95a
    pub(crate) fn method_resolution_order(self, class: TypeRef, below: &mut Vec<TypeRef>) -> Res<Option<Vec<TypeRef>>> {
        if below.len() > MAX_BASE_DEPTH || below.contains(&class) {
            return Ok(None);
        }
        let Some(declared) = self.class_of(class) else { return Ok(Some(vec![class])) };
        let declared = declared.of(self.run.model());
        let mut bases = Vec::new();
        for written in declared.extends.iter().chain(declared.implements.of(self.run.model())) {
            let written = self.run.text(*written);
            let nested = if written.is_empty() { Told::Unsaid } else { self.class_by_path(written, class.file, Some(class.name))? };
            match (nested, bare_class_name(written)) {
                (Told::Is(nested), _) => bases.push(nested),
                (Told::Nothing, _) | (Told::Unsaid, "") => {}
                (Told::Unsaid, base) => {
                    let name = self.run.texts.keep(base);
                    let at = self.locate_class(name, class.file, project_of(self.run, class.file))?;
                    bases.extend(at.map(|file| TypeRef { name, file }));
                }
            }
        }
        // Solidity states the bases most general first: the last that is written is the first that is looked in.
        if self.run.states(self.run.language_of(class.file), |stated| stated.rightmost_base_first) {
            bases.reverse();
        }
        below.push(class);
        let mut lists = Vec::new();
        for base in &bases {
            let Some(line) = self.method_resolution_order(*base, below)? else {
                below.pop();
                return Ok(None);
            };
            lists.push(line);
        }
        below.pop();
        lists.push(bases);
        Ok(merged(class, lists))
    }
}

/// The class and the lists behind it in one order that each of them keeps.
fn merged(class: TypeRef, mut lists: Vec<Vec<TypeRef>>) -> Option<Vec<TypeRef>> {
    let mut order = vec![class];
    loop {
        lists.retain(|list| !list.is_empty());
        if lists.is_empty() {
            return Some(order);
        }
        let in_no_tail = |first: &TypeRef| !lists.iter().any(|list| list[1..].contains(first));
        let head = lists.iter().map(|list| list[0]).find(in_no_tail)?;
        order.push(head);
        for list in lists.iter_mut().filter(|list| list[0] == head) {
            list.remove(0);
        }
    }
}
