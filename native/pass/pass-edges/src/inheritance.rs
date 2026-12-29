use crate::graph::Graph;
use link_api::{NumberSet, Res, Text};
use link_core::{bare_supertype_name, before_brackets, declared_supertypes, Cx};
use model::{ClassInfo, FileAnalysis, FileId, Id};
use pass_classes::{ClassIndex, TypeOptions, TypeResolver};

/// The edges from a class to what it extends or implements where no import says so: a type of the same namespace or package
/// needs none. A base that is written with its package is the class that this names, and never a namesake.
// port: src/core/inheritance-edges.ts#enrichGraphFromInheritance@bbce502c96bb
pub(crate) fn add_inheritance(graph: &mut Graph, cx: Cx) -> Res<()> {
    let options = TypeOptions { include_exports: true, allow_own_file: false, given_names: true };
    let bases = Bases { cx, types: TypeResolver::new(cx.run, options), classes: ClassIndex::new(cx) };
    for file in cx.run.files().iter().filter(|file| !file.classes.is_empty()) {
        let imports = cx.run.imports_of(file.file_path).iter();
        let imported: NumberSet<Text> = imports.flat_map(|import| cx.run.specifiers(import).iter()).collect();
        for class in file.classes.ids() {
            for written in declared_supertypes(cx.run, class.of(cx.run.model()), file) {
                if let Some(base) = bases.file_of(file, class, cx.run.texts.get(written), &imported)? {
                    graph.add(file.file_path, base);
                }
            }
        }
    }
    Ok(())
}

struct Bases<'r, 'm> {
    cx: Cx<'r, 'm>,
    types: TypeResolver<'r, 'm>,
    classes: ClassIndex<'r, 'm>,
}

impl Bases<'_, '_> {
    /// The other file that declares a supertype. A base that an import names is left to the import.
    fn file_of(&self, file: &FileAnalysis, class: Id<ClassInfo>, written: &str, imported: &NumberSet<Text>) -> Res<Option<FileId>> {
        let (cx, model, of) = (self.cx, self.cx.run.model(), class.of(self.cx.run.model()));
        // A name that no text of the run holds is that of no class here.
        let Some(name) = cx.run.texts.find(bare_supertype_name(written)).and_then(Text::said) else { return Ok(None) };
        let (paths, path) = (of.supertype_paths(model), before_brackets(written));
        let is_qualified = cx.own_value(paths, name).is_some() || path.contains(['\\', '.']) || path.contains("::");
        // With its package written, a class may extend another one of its own name, whatever an import binds that name to.
        let is_stated = is_qualified && (paths.is_some() || file.package_name(model).is_some());
        if !is_stated && (name == cx.run.class_name(of) || imported.contains(&name)) {
            return Ok(None);
        }
        if !is_qualified {
            return Ok(self.types.file_of(name, file.file_path));
        }
        let hit = self.classes.resolve(file.file_path, written, Some(class))?;
        Ok(hit.filter(|hit| cx.run.class_name(hit.class.of(model)) == name && hit.file != file.file_path).map(|hit| hit.file))
    }
}
