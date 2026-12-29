//! The classes of the project by name, and the methods that advice can run around.

use super::annotations::simple_name;
use link_api::{Cached, NumberMap, NumberSet, Run, Text};
use link_shared::dispatch::{DispatchCx, Spot};
use link_shared::written::first_part;
use link_shared::{is_test_file, only};
use model::{said, ClassInfo, ClassInfoKind, FileAnalysis, FileId, FunctionInfo, ImportInfo};
use std::rc::Rc;

/// The place of a class in the list of all of them.
pub(super) type ClassNumber = usize;

/// A method that a proxy can stand in front of.
pub(super) struct JoinPoint<'m> {
    pub class: ClassNumber,
    pub method: &'m FunctionInfo,
}

struct Known<'m> {
    file: &'m FileAnalysis,
    class: &'m ClassInfo,
    name: Text,
    /// The name with the package before it.
    full_name: Text,
}

pub(super) struct Project<'r, 'm> {
    pub run: &'r Run<'m>,
    /// In the order of the files.
    classes: Vec<Known<'m>>,
    pub join_points: Vec<JoinPoint<'m>>,
    by_full_name: NumberMap<Text, Vec<ClassNumber>>,
    by_name: NumberMap<Text, Vec<ClassNumber>>,
    supertypes: Cached<ClassNumber, Rc<[ClassNumber]>>,
}

impl<'r, 'm> Project<'r, 'm> {
    /// Test files have no join points, but their classes count where a name is looked up.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#ProjectIndex.constructor@c2860cc7b24c
    pub fn new(cx: &DispatchCx<'r, 'm>) -> Self {
        let (run, model) = (cx.run, cx.run.model());
        let (by_full_name, by_name) = (NumberMap::default(), NumberMap::default());
        let mut project = Project { run, classes: Vec::new(), join_points: Vec::new(), by_full_name, by_name, supertypes: Cached::default() };
        for file in cx.files() {
            let is_test = is_test_file(run.path(file.file_path), file.language, run);
            for class in file.classes.of(model) {
                let (number, name) = (project.classes.len(), run.class_name(class));
                let full_name = run.texts.keep(&qualify(run, file, run.texts.get(name)));
                project.by_full_name.entry(full_name).or_default().push(number);
                project.by_name.entry(name).or_default().push(number);
                project.classes.push(Known { file, class, name, full_name });
                if is_test {
                    continue;
                }
                let is_interface = class.kind == Some(ClassInfoKind::Interface);
                let is_join_point = |method: &&FunctionInfo| {
                    let is_constructor = run.text(method.name) == "constructor" || method.name == name;
                    !is_constructor && method.synthetic(model).is_none() && (method.is_exported || is_interface)
                };
                let methods = class.methods.of(model).iter().filter(is_join_point);
                project.join_points.extend(methods.map(|method| JoinPoint { class: number, method }));
            }
        }
        project
    }

    pub fn classes(&self) -> impl Iterator<Item = (ClassNumber, &'m ClassInfo)> + '_ {
        self.classes.iter().map(|known| known.class).enumerate()
    }

    pub fn class(&self, number: ClassNumber) -> &'m ClassInfo {
        self.classes[number].class
    }

    pub fn file(&self, number: ClassNumber) -> &'m FileAnalysis {
        self.classes[number].file
    }

    /// The file of a class and its name.
    pub fn named(&self, number: ClassNumber) -> (FileId, Text) {
        (self.file(number).file_path, self.classes[number].name)
    }

    /// A method of a class as the end of a link.
    pub fn spot(&self, number: ClassNumber, method: &FunctionInfo) -> Spot {
        Spot::of_method(self.run, self.file(number).file_path, Some(self.class(number)), method)
    }

    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#ProjectIndex.fqnOf@9c701f724ddd
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#fqnOf@b7968e246431
    pub fn full_name(&self, number: ClassNumber) -> &str {
        self.run.texts.get(self.classes[number].full_name)
    }

    /// The class of a full name, where one alone has it.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#ProjectIndex.classByFqn@e60ecbc3e423
    fn class_by_full_name(&self, full_name: &str) -> Option<ClassNumber> {
        only(self.by_full_name.get(&self.run.texts.find(full_name)?)?.iter().copied())
    }

    /// The project's classes that stand above a class, the nearest first. No more are looked for once there are 64.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#ProjectIndex.supertypesOf@5b016245850a
    fn supertypes_of(&self, class: ClassNumber) -> Rc<[ClassNumber]> {
        self.supertypes.get_or(class, || {
            let (run, model) = (self.run, self.run.model());
            let (mut found, mut seen) = (vec![class], NumberSet::from_iter([class]));
            let mut asked = 0;
            while asked < found.len() && found.len() <= 64 {
                let Known { file, class, .. } = self.classes[found[asked]];
                asked += 1;
                for written in class.extends.into_iter().chain(class.implements.of(model).iter().copied()).filter_map(said) {
                    let above = self.resolve_written(file, run.text(written));
                    found.extend(above.filter(|above| seen.insert(*above)));
                }
            }
            found[1..].into()
        })
    }

    /// The names of the types that a method counts as declared in: its class, and the classes above it that have a method of
    /// that name; all of these where `with_all` is set.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#declaringNames@84663e3b40e7
    pub fn declaring_names(&self, at: &JoinPoint, with_all: bool) -> Vec<&str> {
        let has_method = |class: ClassNumber| self.class(class).methods.of(self.run.model()).iter().any(|method| method.name == at.method.name);
        let supertypes = self.supertypes_of(at.class);
        let above = supertypes.iter().copied().filter(|class| with_all || has_method(*class));
        std::iter::once(at.class).chain(above).map(|class| self.full_name(class)).collect()
    }

    /// The one class that a type means as a file writes it (`ClubService`, `com.example.Repo<Club>`).
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#ProjectIndex.resolveWritten@26fc3f9832cb
    fn resolve_written(&self, file: &FileAnalysis, written: &str) -> Option<ClassNumber> {
        let run = self.run;
        let bare = model::trim(first_part(written, '<'));
        if bare.contains('.') {
            return self.class_by_full_name(bare);
        }
        if let Some(full_name) = imported_name(run, file, bare, |_| false).filter(|name| !name.is_empty()) {
            return self.class_by_full_name(full_name);
        }
        let of_package = |class: &&ClassNumber| package_of(run, self.file(**class)) == package_of(run, file);
        only(self.by_name.get(&run.texts.find(bare)?)?.iter().filter(of_package).copied())
    }

    /// The full name of a type as a file calls it: through its imports, a wildcard only where one alone of the imported
    /// packages has the class, else the class of its own package.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#resolveSimpleName@12081b9ad1e0
    pub fn full_name_in(&self, file: &FileAnalysis, name: &str) -> Option<&str> {
        let run = self.run;
        if let Some(imported) = imported_name(run, file, name, |source| self.class_by_full_name(source).is_some()) {
            return Some(imported).filter(|name| !name.is_empty());
        }
        let wildcards = run.imports_of(file.file_path).iter().filter(|import| import.is_namespace);
        let of_package = wildcards.filter_map(|import| self.class_by_full_name(&[run.text(import.source), ".", name].concat()));
        let class = only(of_package).or_else(|| self.class_by_full_name(&qualify(run, file, name)))?;
        Some(self.full_name(class)).filter(|full_name| !full_name.is_empty())
    }
}

fn package_of<'m>(run: &Run<'m>, file: &FileAnalysis) -> &'m str {
    file.package_name(run.model()).map_or("", |package| run.text(package))
}

/// A name of the file's own package with that package before it.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#qualify@7657844d152c
fn qualify(run: &Run, file: &FileAnalysis, name: &str) -> String {
    match package_of(run, file) {
        "" => name.to_string(),
        package => [package, ".", name].concat(),
    }
}

/// The full name that a single import of the file gives a type: by the last part of it, or by the alias, beside which the
/// name itself is not known (`import league.Mechanic as Fixer`). A static import names a member, and no type but where
/// `is_class` knows a class by all of it.
fn imported_name<'m>(run: &Run<'m>, file: &FileAnalysis, name: &str, is_class: impl Fn(&str) -> bool) -> Option<&'m str> {
    let model = run.model();
    let names = |import: &&ImportInfo| {
        let source = run.text(import.source);
        if import.is_namespace || (import.in_scope.is_some() && !is_class(source)) {
            return false;
        }
        match import.aliases(model).filter(|aliases| !aliases.is_empty()) {
            Some(aliases) => aliases.rows(model).iter().any(|alias| run.text(alias.key) == name && run.text(alias.value) == simple_name(source)),
            None => simple_name(source) == name,
        }
    };
    run.imports_of(file.file_path).iter().find(names).map(|import| run.text(import.source))
}

/// Whether an annotation as the file writes it is the annotation type of that full name.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#namesAnnotation@0b9884569826
pub(super) fn names_annotation(run: &Run, file: &FileAnalysis, written: &str, full_name: &str) -> bool {
    if simple_name(written) != simple_name(full_name) {
        return false;
    }
    if written.contains('.') {
        return written == full_name;
    }
    if let Some(imported) = imported_name(run, file, written, |_| false).filter(|name| !name.is_empty()) {
        return imported == full_name;
    }
    // Of a name without a package the TypeScript takes all but the last letter for the package. Half of a letter is no name.
    let package = full_name.rfind('.').map(|at| &full_name[..at]).or_else(|| full_name.strip_suffix(|last: char| last.len_utf16() == 1));
    package.is_some_and(|package| {
        let mut imports = run.imports_of(file.file_path).iter();
        imports.any(|import| import.is_namespace && run.text(import.source) == package) || package_of(run, file) == package
    })
}
