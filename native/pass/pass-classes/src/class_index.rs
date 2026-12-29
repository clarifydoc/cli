use crate::{ImportIndex, TypeOptions, TypeResolver};
use js_regex::{js_regex, JsRegex};
use link_api::{Res, Text};
use link_core::{bare_supertype_name, before_brackets, Cx, Told};
use model::{trim, ClassInfo, FileId, Id};
use std::cell::OnceCell;

/// A class with its file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClassRef {
    pub file: FileId,
    pub class: Id<ClassInfo>,
}

/// The classes of the project as their files name each other's.
pub struct ClassIndex<'r, 'm> {
    cx: Cx<'r, 'm>,
    imports: ImportIndex<'r, 'm>,
    /// Made for the first name that only the rules of it can place.
    types: OnceCell<TypeResolver<'r, 'm>>,
}

impl<'r, 'm> ClassIndex<'r, 'm> {
    pub fn new(cx: Cx<'r, 'm>) -> Self {
        ClassIndex { cx, imports: ImportIndex::new(cx), types: OnceCell::new() }
    }

    /// The first class of the file with the name.
    pub fn class_named(&self, file: FileId, name: Text) -> Option<ClassRef> {
        let run = self.cx.run;
        let found = run.analysis(file).classes.ids().find(|class| run.class_name(class.of(run.model())) == name)?;
        Some(ClassRef { file, class: found })
    }

    /// The class that a supertype means which a file writes, in the header of a class where one is given: the one that its
    /// package or namespace holds, then a class of the file, then what an import binds the name or what stands before it to,
    /// then the rules of [`TypeResolver`].
    // port: src/core/class-index.ts#buildClassIndex@1415063b09f4
    pub fn resolve(&self, from: FileId, written: &str, header: Option<Id<ClassInfo>>) -> Res<Option<ClassRef>> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        // A text that nobody holds is the name of no class.
        let Some(name) = texts.find(bare_supertype_name(written)).and_then(Text::said) else { return Ok(None) };
        match cx.supertype_file(from, header, written)? {
            Told::Is(file) => return Ok(self.class_named(file, name)),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        if let Some(own) = self.class_named(from, name) {
            return Ok(Some(own));
        }
        for binding in bindings(written).into_iter().filter_map(|binding| texts.find(binding)?.said()) {
            let Some(file) = self.imports.local_for(from, binding)? else { continue };
            let exported = || self.is_default(from, binding).then(|| cx.default_export_name(file)).flatten();
            if let Some(found) = self.class_named(file, name).or_else(|| self.class_named(file, exported()?)) {
                return Ok(Some(found));
            }
        }
        if let Some(source) = self.imports.source_for(from, name) {
            if self.imports.local_for(from, name)?.is_none() {
                return self.by_package_path(from, texts.get(source), name);
            }
        }
        let options = TypeOptions { include_exports: false, allow_own_file: true, given_names: false };
        let types = self.types.get_or_init(|| TypeResolver::new(cx.run, options));
        Ok(types.file_of(name, from).and_then(|file| self.class_named(file, name)))
    }

    /// Whether an import of the file binds the name to what a module exports as its default.
    fn is_default(&self, from: FileId, binding: Text) -> bool {
        self.cx.run.imports_of(from).iter().any(|import| import.is_default && self.cx.run.specifiers(import).first() == Some(binding))
    }

    /// A name that is imported and leads to no file is of a library, unless the import spells the package of a class here
    /// (`import com.example.league.Club;`).
    fn by_package_path(&self, from: FileId, source: &str, name: Text) -> Res<Option<ClassRef>> {
        if !package_path().test(source) {
            return Ok(None);
        }
        Ok(self.cx.paths.resolve_target(source, from)?.and_then(|file| self.class_named(file, name)))
    }
}

/// The names of a written supertype that an import may bind, in the order in which they are asked for: its own, the module
/// before it (`league.base` of `league.base.Club`), and the first one (`base` of `base.Club`).
fn bindings(written: &str) -> [&str; 3] {
    let path = trim(before_brackets(written));
    let head = path.split(['\\', '.']).flat_map(|part| part.split("::")).next().unwrap_or("");
    let module = path.rsplit_once('.').map_or("", |(module, _)| module);
    let by_dots = module.contains('.') && !written.contains('\\') && !written.contains("::");
    [bare_supertype_name(written), if by_dots { module } else { "" }, head]
}

/// The names of a package and of what it holds.
fn package_path() -> &'static JsRegex {
    js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_an_import_may_bind_of_a_written_supertype() {
        assert_eq!(bindings("Club<Kit>"), ["Club", "", "Club"]);
        assert_eq!(bindings("base.Club(Kit)"), ["Club", "", "base"]);
        assert_eq!(bindings(" league.base.Club[Kit.Shirt] "), ["Club", "league.base", "league"]);
        assert_eq!(bindings(r"League\Base\Club"), ["Club", "", "League"]);
        assert_eq!(bindings("League::Base::Club"), ["Club", "", "League"]);
        assert_eq!(bindings("league.base.Club<Cup::Kit>"), ["Club", "", "league"], "the mark of a namespace anywhere");
        assert_eq!(bindings("::League::Club"), ["Club", "", ""]);
    }

    #[test]
    fn a_package_path_has_two_names_or_more() {
        let found = ["com.example.league.Club", "league.Club", "Club", "league..Club", "league.", "league/Club", "league.1st", "@cup.Club"];
        assert_eq!(found.map(|source| package_path().test(source)), [true, true, false, false, false, false, false, false]);
    }
}
