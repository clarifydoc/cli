//! The class that a path of names means where a nested class is an attribute of its owner.

use crate::basics::names::{before_brackets, before_last};
use crate::calls::guards::open;
use crate::context::Told;
use crate::shape::SETUP;
use crate::tables::{bare_class_name, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileAnalysis, FileId, Id, ImportInfo, ManifestFactsHas};

impl<'m> Cx<'_, 'm> {
    /// The class of the name that the class or the nearest of its bases nests. A class that a method of the owner holds is a
    /// local of that method. `None` where a nearer class declares a method or a property of the name, for that is what the name
    /// reads, where an owner declares it twice, and for an owner that its file declares twice and `class` says not which.
    /// `above_own` asks the bases only.
    // port: src/core/symbol-linker.ts#nestedClassMember@63b74b3008da
    pub(crate) fn nested_class_member(self, class: TypeRef, name: Text, above_own: bool) -> Res<Option<TypeRef>> {
        if !self.nested_are_members(class.file) || !self.nested_class_names().contains(name) {
            return Ok(None);
        }
        self.caches.type_files.nested_members.get_or_try((class, name, above_own), || self.nested_class_member_uncached(class, name, above_own))
    }

    // port: src/core/symbol-linker.ts#nestedClassMemberUncached@77fddd5eaef0
    fn nested_class_member_uncached(self, class: TypeRef, name: Text, above_own: bool) -> Res<Option<TypeRef>> {
        let (run, model) = (self.run, self.run.model());
        let several = run.states(run.language_of(class.file), |stated| stated.multiple_inheritance)
            && self.class_of(class).is_some_and(|start| !start.of(model).implements.is_empty());
        let line = if several { self.method_resolution_order(class, &mut Vec::new())? } else { None };
        let line = match line {
            Some(line) => line,
            None => self.base_chain(class)?,
        };
        for class in &line[usize::from(above_own).min(line.len())..] {
            let Some(id) = self.class_of(*class) else { return Ok(None) };
            if !run.texts.get(class.name).contains("@L") && self.twins(class.file).has(class.name) {
                return Ok(None);
            }
            let owner = id.of(model);
            let mut bound_members = owner.bound_members(model).unwrap_or_default().of(model).iter();
            let bound = bound_members.find(|bound| bound.name == name).map(|bound| model::said(bound.of));
            let methods = owner.methods.of(model);
            let reads_property = || !bound.is_some_and(|of| of.is_some()) && owner.properties.of(model).iter().any(|property| property.name == name);
            if methods.iter().any(|method| method.name == name) || reads_property() {
                return Ok(None);
            }
            let local = |inner: &ClassInfo| methods.iter().any(|method| method.line < inner.line && inner.end_line <= method.end_line);
            let held: Vec<_> = self.inside(class.file, id, name).into_iter().filter(|inner| !local(inner)).collect();
            if !held.is_empty() {
                return Ok(self.only(class.file, &held));
            }
            if let Some(of) = bound {
                return of.map_or(Ok(None), |of| self.bound_class(run.text(of), id, class.file));
            }
        }
        Ok(None)
    }

    /// The classes of the name whose innermost class around them is the given one of the file.
    fn inside(self, file: FileId, owner: Id<ClassInfo>, name: Text) -> Vec<&'m ClassInfo> {
        let nesting = self.class_nesting(file);
        let classes = self.run.analysis(file).classes;
        let place = classes.place_of(owner);
        nesting.named.of(name).filter(|class| nesting.around[*class as usize] == place).map(|class| &classes.of(self.run.model())[class as usize]).collect()
    }

    /// The place of the class that stands around one of the file, if one does.
    fn class_around(self, file: FileId, class: Id<ClassInfo>) -> Option<u32> {
        let place = self.run.analysis(file).classes.place_of(class)?;
        self.class_nesting(file).around[place as usize]
    }

    /// The one class of the list, by the key that its file gives it.
    fn only(self, file: FileId, classes: &[&ClassInfo]) -> Option<TypeRef> {
        let [class] = classes else { return None };
        Some(TypeRef { name: self.twins(file).class_key_in(self.run, class), file })
    }

    /// The class that a class body names by a path (`Kit = Club.Kit`, or `Kit = Rim` beside a nested `Rim`), read where the
    /// owner stands.
    // port: src/core/symbol-linker.ts#boundClass@8bd042af2195
    fn bound_class(self, path: &str, owner: Id<ClassInfo>, file: FileId) -> Res<Option<TypeRef>> {
        if let Some(name) = self.run.texts.find(path).filter(|_| !path.contains('.')) {
            let beside = self.inside(file, owner, name);
            if beside.len() == 1 {
                return Ok(self.only(file, &beside));
            }
        }
        match self.class_by_path(path, file, None)? {
            Told::Is(named) => Ok(Some(named).filter(|named| self.class_of(*named).is_some())),
            Told::Nothing => Ok(None),
            Told::Unsaid => {
                let texts = &self.run.texts;
                let (name, project) = (texts.keep(bare_class_name(path)), self.run.analysis(file).project_id.into());
                let found = self.type_ref_for(name, file, project, None, Told::Is(texts.keep(path)))?;
                Ok(found.map(|found| found.class).filter(|class| self.class_of(*class).is_some()))
            }
        }
    }

    /// The class that a path means which the file writes, in the header of its class `within` where that is given
    /// (`classByPath`). A bare name in a header is first a class that the class around `within` nests above it. A path through a
    /// package or a namespace is read before that, in any language. [`Told::Nothing`]: only the nested namesake of another class
    /// has the name. [`Told::Unsaid`]: the path says nothing, the name decides.
    // port: src/core/symbol-linker.ts#classByPath@ac978cb6dc53
    pub(crate) fn class_by_path(self, written: &str, file: FileId, within: Option<Text>) -> Res<Told<TypeRef>> {
        let from = within.and_then(|name| self.class_of(TypeRef { name, file }));
        if self.run.gives(self.run.language_of(file), ManifestFactsHas::LexicalConstants) {
            let base = within.map(|within| self.lexical_base(written, file, within)).transpose()?.flatten();
            return Ok(Told::or_unsaid(base));
        }
        if within.is_some() {
            let pinned = self.written_supertype(written, file, from)?;
            if pinned != Told::Unsaid {
                return Ok(pinned);
            }
        }
        let whole = model::trim(before_brackets(written));
        let path: Vec<&str> = whole.split('.').collect();
        let imported = self.through_imported_module(whole, file)?;
        if imported != Told::Unsaid {
            return Ok(imported);
        }
        if !self.nested_are_members(file) {
            return Ok(Told::Unsaid);
        }
        if !self.nested_class_names().has_text(&self.run.texts, bare_class_name(written)) {
            return Ok(Told::Unsaid);
        }
        let key = (file, within, self.run.texts.keep(whole));
        let caches = &self.caches.type_files;
        let answer = || self.class_by_path_uncached(&path, file, from);
        // A hierarchy that leads back here (`class A(B.Kit)`, `class B(A.Kit)`) finds no class.
        let Some(_open) = open(&caches.by_path_open, key) else { return Ok(Told::Nothing) };
        caches.by_path.get_or_try(key, answer)
    }

    fn class_by_path_uncached(self, path: &[&str], file: FileId, from: Option<Id<ClassInfo>>) -> Res<Told<TypeRef>> {
        // A class that a function declares sees the names of that function first, and another rule reads those.
        if path.len() == 1 && from.is_some_and(|from| self.in_function(file, from)) {
            return Ok(Told::Unsaid);
        }
        if let Some(found) = self.class_at_path(path, file, from)? {
            return Ok(Told::Is(found));
        }
        let leaf = self.run.texts.keep(path[path.len() - 1]);
        Ok(if self.name_reaches_nested(leaf, file)? { Told::Nothing } else { Told::Unsaid })
    }

    /// The class of a type that is written through an imported module (`away.Base` after `import away`), in a file that declares
    /// a class of the last name itself: never that one. [`Told::Nothing`] where the module is a library's or holds none,
    /// [`Told::Unsaid`] for any other path, and where a nested class is no member of its owner for one whose first name is not
    /// bound to a whole module.
    // port: src/core/symbol-linker.ts#throughImportedModule@b5b8c98a0a7c
    pub(crate) fn through_imported_module(self, whole: &str, file: FileId) -> Res<Told<TypeRef>> {
        let path: Vec<&str> = whole.split('.').collect();
        let [module @ .., leaf] = &path[..] else { return Ok(Told::Unsaid) };
        let Some(leaf) = self.run.texts.find(leaf).filter(|leaf| !module.is_empty() && self.tables.class_at.has(file, *leaf)) else {
            return Ok(Told::Unsaid);
        };
        let [first, qualifier] = [module[0], before_last(whole, ".")].map(|name| self.run.texts.find(name));
        if first.is_some_and(|first| self.tables.class_at.has(file, first) || self.module_assigns(file, first)) {
            return Ok(Told::Unsaid);
        }
        let members = self.nested_are_members(file);
        let binds = |import: &ImportInfo| {
            !import.is_type && (members || import.is_namespace) && [first, qualifier].into_iter().flatten().any(|name| self.run.specifiers(import).has(name))
        };
        if !self.run.imports_of(file).iter().any(binds) {
            return Ok(Told::Unsaid);
        }
        if let Some(found) = self.module_qualified_type(whole, leaf, file)? {
            return Ok(Told::Is(found));
        }
        // `Club.Kit` after `from league import Club`: a class's, which the walk through the class finds.
        let owner = self.run.texts.keep(module[module.len() - 1]);
        Ok(if self.locate_class(owner, file, project_of(self.run, file))?.is_some() { Told::Unsaid } else { Told::Nothing })
    }

    /// Whether the bare name would lead the file to a class that another one nests, which only its owner reaches.
    // port: src/core/symbol-linker.ts#nameReachesNested@417135de505a
    pub(crate) fn name_reaches_nested(self, name: Text, file: FileId) -> Res<bool> {
        if self.only_nested_in(file, name) && !self.module_assigns(file, name) {
            return Ok(true);
        }
        let Some(at) = self.locate_class(name, file, project_of(self.run, file))? else { return Ok(false) };
        let class = self.class_of(TypeRef { name, file: at });
        Ok(class.is_some_and(|class| self.class_around(at, class).is_some()))
    }

    /// The first name as the file reads it, then each next one as a class that the one before nests, or that a module holds.
    // port: src/core/symbol-linker.ts#classAtPath@aadfecafef5b
    pub(crate) fn class_at_path(self, path: &[&str], file: FileId, within: Option<Id<ClassInfo>>) -> Res<Option<TypeRef>> {
        let (last, owners) = path.split_last().expect("a path has a name");
        let leaf = self.run.texts.keep(last);
        if owners.is_empty() {
            return self.class_at_name(leaf, file, within);
        }
        match self.class_at_path(owners, file, within)? {
            Some(owner) => self.nested_class_member(owner, leaf, false),
            None => self.module_qualified_type(&path.join("."), leaf, file),
        }
    }

    fn class_at_name(self, name: Text, file: FileId, within: Option<Id<ClassInfo>>) -> Res<Option<TypeRef>> {
        let (model, analysis) = (self.run.model(), self.run.analysis(file));
        let around = |class: Id<ClassInfo>| self.class_around(file, class);
        // The classes that no function holds: those beside `within` in the body of its owner, above it, then the file's own.
        let free = |class: &Id<ClassInfo>| self.run.class_name(class.of(model)) == name && !self.in_function(file, *class) && Some(*class) != within;
        let free: Vec<Id<ClassInfo>> = analysis.classes.ids().filter(free).collect();
        let owner = within.and_then(|within| Some((around(within)?, within.of(model).line)));
        let beside = owner.and_then(|(owner, line)| free.iter().rfind(|class| around(**class) == Some(owner) && class.of(model).line < line));
        let top: Vec<&ClassInfo> = match beside {
            Some(class) => vec![class.of(model)],
            None => free.iter().filter(|class| around(**class).is_none()).map(|class| class.of(model)).collect(),
        };
        if !top.is_empty() {
            return Ok(self.only(file, &top));
        }
        if !analysis.imports.of(model).iter().any(|import| self.run.specifiers(import).has(name)) {
            return Ok(None);
        }
        let project = project_of(self.run, file);
        let (name, at) = match self.imported_type_ref(name, file, project)? {
            Some(imported) => imported,
            None => (name, self.locate_class(name, file, project)?),
        };
        Ok(at.filter(|at| *at != file).map(|file| TypeRef { name, file }).filter(|class| self.class_of(*class).is_some()))
    }

    /// Whether statements of the module itself assign the name: one of the top level, one in a block of an index file, or a
    /// typed one in a block. One in a block beside an import of the name is what that import falls back to.
    // port: src/core/symbol-linker.ts#moduleAssigns@55abba565c52
    pub(crate) fn module_assigns(self, file: FileId, name: Text) -> bool {
        let model = self.run.model();
        let analysis: &FileAnalysis = self.run.analysis(file);
        let assigned = || analysis.module_names.unwrap_or_default().of(model).iter().any(|assigned| assigned.name == name);
        let in_block = || analysis.block_names(model).unwrap_or_default().of(model).iter().any(|block| *block == name);
        let imported = || {
            let mut imports = analysis.imports.of(model).iter();
            imports.any(|import| !import.is_type && import.scope(model).is_none() && self.run.specifiers(import).has(name))
        };
        let typed = || {
            let setup = analysis.functions.of(model).iter().find(|function| self.run.text(function.name) == SETUP);
            setup.is_some_and(|setup| setup.local_types.unwrap_or_default().of(model).iter().any(|local| local.name == name))
        };
        assigned() || (in_block() && !imported()) || typed()
    }
}
