//! A class that is declared in several places: its methods beside it in the directory (Go), the other parts of a partial
//! class, blocks that add to it.

use crate::classes::declaration::{is_type_part, namespace_holds, namespace_text};
use crate::classes::{Hit, MemberSide};
use crate::languages::{imports_share_scope, parts_in_directory_of, types_span_files};
use crate::lookup::constants::lexical_path_of;
use crate::lookup::evidence::package_at;
use crate::lookup::pick::Keep;
use crate::tables::{class_key, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::{LexicalPath, Text};
use link_shared::{dir_with_slash, extension_family};
use model::{says, ClassInfo, FileId, Language};

impl<'r, 'm> Cx<'r, 'm> {
    /// The files that define the member of a class of the name (`qualifiedDefs`).
    pub(super) fn files_with_member(self, language: Language, class: Text, member: Text) -> &'r [FileId] {
        let texts = &self.run.texts;
        let name = if self.case_insensitive(language) {
            texts.find(&[texts.get(class), ".", texts.get(member)].concat().to_lowercase())
        } else {
            self.member_name(class, member)
        };
        name.and_then(|name| self.tables.qualified_defs.get(name)).map_or(&[], Vec::as_slice)
    }

    /// The method of the class that another file than that of its declaration defines, where the language puts it there: a Go
    /// method beside its type, the other half of a partial class, a block that implements an interface for the type. One or
    /// none, but of several the part in `near`, the file of the caller.
    // port: src/core/symbol-linker.ts#methodBesideClass@6c9e4a257096
    pub(crate) fn method_beside_class(self, class: TypeRef, method: Text, near: Option<FileId>) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(class.file);
        if !types_span_files(run, language) {
            return Ok(None);
        }
        // Where constants are looked up by the scopes around them, the parts of a class are declared at one path. The file may
        // know its own declaration by a key of a twin; the parts have the name.
        let path_of = lexical_path_of(run, language)?;
        let declared = self.class_info(class);
        let name = declared.filter(|_| path_of.is_some()).map_or(class.name, |declared| run.class_name(declared));
        let files = self.files_with_member(language, name, method);
        if files.is_empty() {
            return Ok(None);
        }
        let own_path = path_of.and_then(|path_of| Some((path_of, self.constant_path_at(path_of, class)?)));
        // With a field of the name, a method of it in another directory is that of a namesake.
        let holds_field = declared.is_some_and(|declared| declared.properties.of(model).iter().any(|field| Text::from(field.name) == method));
        let dir_of = |file: FileId| dir_with_slash(run.path(file));
        let (dir, project) = (dir_of(class.file), project_of(run, class.file));
        let family = extension_family(run.path(class.file), run);
        let namespace = namespace_text(run, declared);
        let nested_packages = run.states(language, |stated| stated.nested_package_lookup);
        let package_of = |file| package_at(run, run.analysis(file), self.class_info(TypeRef { name: class.name, file }).map(|class| class.line));
        // Where a type has one declaration and blocks of members apart, another file's declaration is a namesake to the file
        // that writes the one.
        let one_declaration = near == Some(class.file)
            && declared.is_some_and(|declared| !is_type_part(run, declared))
            && run.states(language, |stated| stated.member_blocks.map(|_| true));
        let is_part = |file: &FileId| {
            let file = *file;
            if file == class.file || extension_family(run.path(file), run) != family {
                return false;
            }
            if own_path.as_ref().is_some_and(|(path_of, path)| !self.declares_at_path(*path_of, TypeRef { name, file }, method, path)) {
                return false;
            }
            // A part in another language of the family (the code block of a markup file) states no package.
            if nested_packages && run.language_of(file) == language && package_of(file) != package_of(class.file) {
                return false;
            }
            let part = self.class_info(TypeRef { name, file });
            let elsewhere = |part: &ClassInfo| {
                let other = run.class_namespace(part).is_some_and(|own| run.texts.get(own) != namespace);
                other || part.file_local(model).is_some() || (one_declaration && !is_type_part(run, part))
            };
            if part.is_some_and(elsewhere) {
                return false;
            }
            if dir_of(file) == dir {
                return true;
            }
            // A block that implements an interface for the type may come from any sub-project.
            let joins = |part: &ClassInfo| project_of(run, file) == project || (part.extension.is_some() && !part.implements.is_empty());
            !holds_field && !parts_in_directory_of(run, language) && part.is_some_and(joins)
        };
        let mut hits: Vec<FileId> = files.iter().copied().filter(is_part).collect();
        // One part declares a property that no call means, another one the function.
        if hits.len() > 1 {
            let mut called = Vec::new();
            for &file in &hits {
                if !self.member_symbol(TypeRef { name, file }, method)?.is_some_and(|def| self.holds_no_function(def, file, near)) {
                    called.push(file);
                }
            }
            keep_some(&mut hits, called);
        }
        // A part beside the declaration comes before one of another directory.
        if hits.len() > 1 {
            let beside = hits.iter().copied().filter(|file| dir_of(*file) == dir).collect();
            keep_some(&mut hits, beside);
        }
        if !hits.is_empty() && imports_share_scope(run, language) {
            hits = self.parts_that_include(class, hits)?;
        }
        // Of several, one for each platform, the build of the caller compiles its own.
        let hit = match hits[..] {
            [hit] => Some(hit),
            _ => near.filter(|near| hits.contains(near)),
        };
        let Some(hit) = hit else { return Ok(None) };
        let twin = own_path.and_then(|(path_of, path)| self.twin_declaring_at(path_of, TypeRef { name, file: hit }, method, &path));
        let def = self.member_symbol(TypeRef { name: twin.unwrap_or(name), file: hit }, method)?;
        Ok(def.map(|def| Hit { file: hit, symbol: def.name, line: def.line }))
    }

    /// Of the parts those whose includes reach the declaration of the class. Where none of several does, a part goes that only
    /// defines members out of line and includes another declaration of the name: they are that namesake's.
    fn parts_that_include(self, class: TypeRef, mut hits: Vec<FileId>) -> Res<Vec<FileId>> {
        if hits.len() > 1 {
            let mut seeing = Vec::new();
            for &file in &hits {
                if self.include_closure(file)?.get(class.file).is_some() {
                    seeing.push(file);
                }
            }
            if !seeing.is_empty() {
                return Ok(seeing);
            }
        }
        if self.class_info(class).is_none_or(|declared| declared.extension.is_some()) {
            return Ok(hits);
        }
        let mut rivals = self.declaration_candidates(&self.tables.class_at, class.name, self.tables.class_files.of(class.name), Keep::Declared);
        rivals.retain(|file| *file != class.file);
        if rivals.is_empty() {
            return Ok(hits);
        }
        let mut kept = Vec::new();
        for file in hits.drain(..) {
            let declares = self.class_info(TypeRef { name: class.name, file }).is_some_and(|own| own.extension.is_none());
            let sees = self.include_closure(file)?;
            if declares || sees.get(class.file).is_some() || !rivals.iter().any(|rival| sees.get(*rival).is_some()) {
                kept.push(file);
            }
        }
        Ok(kept)
    }

    /// The constant path that the class is declared at. `None` where the file declares none.
    // port: src/core/symbol-linker.ts#constantPathAt@a26166877afa
    pub(crate) fn constant_path_at(self, path_of: LexicalPath, class: TypeRef) -> Option<String> {
        let classes = self.run.analysis(class.file).classes.of(self.run.model());
        self.class_info(class).map(|class| path_of(class, classes, self.run))
    }

    /// Whether the file can hold the method of the class at the path: a declaration there has it, or no class of the file bears
    /// the name.
    // port: src/core/symbol-linker.ts#declaresAtPath@49a174675f73
    fn declares_at_path(self, path_of: LexicalPath, class: TypeRef, method: Text, path: &str) -> bool {
        let classes = self.run.analysis(class.file).classes.of(self.run.model());
        !classes.iter().any(|one| self.run.class_name(one) == class.name) || self.declaring_at(path_of, class, method, path).is_some()
    }

    /// Where the file declares the class more than once, the key of the declaration at the path that has the method.
    // port: src/core/symbol-linker.ts#twinDeclaringAt@5909a2124cbf
    fn twin_declaring_at(self, path_of: LexicalPath, class: TypeRef, method: Text, path: &str) -> Option<Text> {
        if !self.twins(class.file).has(class.name) {
            return None;
        }
        self.declaring_at(path_of, class, method, path).map(|twin| class_key(self.run, twin))
    }

    /// The first declaration of the class at the path that has the method.
    fn declaring_at(self, path_of: LexicalPath, class: TypeRef, method: Text, path: &str) -> Option<&'m ClassInfo> {
        let (run, model) = (self.run, self.run.model());
        let classes = run.analysis(class.file).classes.of(model);
        let has_method = |one: &ClassInfo| one.methods.of(model).iter().any(|own| Text::from(own.name) == method);
        classes.iter().find(|one| run.class_name(one) == class.name && has_method(one) && path_of(one, classes, run) == path)
    }

    /// Where a type gets its members from blocks apart from its declaration, the member that a block of the caller's own
    /// sub-project gives a type of another one, whose file has it only for an interface (`impl From<&Mechanic> for Badge` here,
    /// `impl From<u32> for Badge` there): the caller wrote the one it calls.
    // port: src/core/symbol-linker.ts#ownUnitsPart@a9d073828c45
    pub(crate) fn own_units_part(self, file: FileId, class: TypeRef, method: Text) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let project = project_of(run, file);
        if project == project_of(run, class.file) || !run.states(run.language_of(file), |stated| stated.member_blocks.map(|_| true)) {
            return Ok(None);
        }
        let parts = self.class_parts_named(class.file).of(class.name).flat_map(|part| part.of(model).methods.of(model));
        let mut declared = parts.filter(|own| Text::from(own.name) == method).peekable();
        if declared.peek().is_none() || declared.any(|own| !says(own.trait_impl(model))) {
            return Ok(None);
        }
        let near = self.type_file_for(class.name, file, project, class.name)?.map(|file| TypeRef { name: class.name, file });
        let Some(near) = near.filter(|near| project_of(run, near.file) == project) else { return Ok(None) };
        if !self.class_info(near).is_some_and(|part| is_type_part(run, part)) {
            return Ok(None);
        }
        let hit = self.find_method_in_class(near.name, near.file, method, Some(file), MemberSide::Instance, false)?;
        Ok(hit.filter(|hit| project_of(run, hit.file) == project))
    }

    /// The base that another part of the class in its directory states: no private namesake's, and none of another namespace or
    /// constant path.
    // port: src/core/symbol-linker.ts#baseOfSplitType@b313845c4267
    pub(crate) fn base_of_split_type(self, class: TypeRef) -> Res<Option<Text>> {
        let (run, language) = (self.run, self.run.language_of(class.file));
        if !types_span_files(run, language) {
            return Ok(None);
        }
        let own = self.class_info(class);
        let own_path =
            lexical_path_of(run, language)?.zip(own).and_then(|(path_of, own)| Some((path_of, run.class_name(own), self.constant_path_at(path_of, class)?)));
        let name = own_path.as_ref().map_or(class.name, |(_, name, _)| *name);
        let dir = dir_with_slash(run.path(class.file));
        let beside = self.tables.class_files.of(name).iter().copied().filter(|file| *file != class.file && dir_with_slash(run.path(*file)) == dir);
        for file in beside {
            let part = match &own_path {
                Some((path_of, name, path)) => {
                    let classes = run.analysis(file).classes.of(run.model());
                    classes.iter().find(|part| says(part.extends) && run.class_name(part) == *name && path_of(part, classes, run) == *path)
                }
                None => self
                    .class_info(TypeRef { name, file })
                    .filter(|part| says(part.extends) && !self.private_class_in(file, name) && own.is_none_or(|own| namespace_holds(run, own, part))),
            };
            if let Some(base) = part.and_then(|part| part.extends) {
                return Ok(Some(base.into()));
            }
        }
        Ok(None)
    }
}

/// Leaves only the chosen ones, where there are any.
fn keep_some(hits: &mut Vec<FileId>, chosen: Vec<FileId>) {
    if !chosen.is_empty() {
        *hits = chosen;
    }
}
