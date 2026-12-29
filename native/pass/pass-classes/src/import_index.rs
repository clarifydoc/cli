use link_api::{Cached, NumberMap, NumberSet, PerFile, Res, Text};
use link_core::Cx;
use model::{said, FileId, ImportInfo, ManifestFactsHas};

/// What the names that a file imports stand for. The names of an import are those that its file was read with: the index of
/// the TypeScript is made before the linker finds out what an import really binds.
pub struct ImportIndex<'r, 'm> {
    cx: Cx<'r, 'm>,
    files: Cached<(FileId, Text), Option<FileId>>,
    apart: PerFile<NumberSet<Text>>,
}

impl<'r, 'm> ImportIndex<'r, 'm> {
    pub fn new(cx: Cx<'r, 'm>) -> Self {
        ImportIndex { cx, files: Cached::default(), apart: PerFile::default() }
    }

    /// The file that the name is imported from (`localFor`).
    // port: src/core/import-index.ts#buildImportIndex@fdff894dfa3d
    pub fn local_for(&self, file: FileId, name: Text) -> Res<Option<FileId>> {
        self.files.get_or_try((file, name), || {
            for import in self.binding(file, name) {
                if let Some(found) = self.resolved(file, import, name)? {
                    return Ok(Some(found));
                }
            }
            Ok(None)
        })
    }

    /// The path of the first import that binds the name (`sourceFor`). An empty one counts as none.
    pub fn source_for(&self, file: FileId, name: Text) -> Option<Text> {
        self.binding(file, name).next().and_then(|import| said(import.source)).map(Text::from)
    }

    /// The imports of the file that bind the name for all of it. An include binds the name of its header, without the ending.
    fn binding(&self, file: FileId, name: Text) -> impl Iterator<Item = &'m ImportInfo> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let imports = if self.apart.of(run, file, || self.bound_apart(file)).contains(&name) { &[] } else { run.imports_of(file) };
        imports.iter().filter(move |import| {
            let stem = said(import.include_stem).is_some_and(|stem| stem == name);
            stem || import.specifiers.of(model).iter().any(|listed| *listed == name)
        })
    }

    /// The names that no import of the file's own level binds and its functions bind to different modules.
    // port: src/core/import-index.ts#namesBoundApart@88c49f1d9666
    fn bound_apart(&self, file: FileId) -> NumberSet<Text> {
        let (model, imports) = (self.cx.run.model(), self.cx.run.imports_of(file));
        let mut apart = NumberSet::default();
        let scoped = |import: &&ImportInfo| import.scope(model).is_some();
        if !imports.iter().any(|import| scoped(&import)) {
            return apart;
        }
        let names = |import: &ImportInfo| import.specifiers.of(model).iter().map(|name| Text::from(*name));
        let file_wide: NumberSet<Text> = imports.iter().filter(|import| !scoped(import)).flat_map(names).collect();
        let mut sources = NumberMap::default();
        for import in imports.iter().filter(scoped) {
            for name in names(import) {
                let before = sources.insert(name, import.source);
                if before.is_some_and(|before| before != import.source) && !file_wide.contains(&name) {
                    apart.insert(name);
                }
            }
        }
        apart
    }

    /// The file of an import, by the name that its module exports.
    fn resolved(&self, file: FileId, import: &ImportInfo, name: Text) -> Res<Option<FileId>> {
        let Cx { run, .. } = self.cx;
        let name = self.exported_name(import, name);
        if run.gives(run.language_of(file), ManifestFactsHas::ResolveImport) {
            self.cx.resolve_import(file, import.source.into(), Some(name))
        } else {
            self.cx.resolve_import_source(file, run.text(import.source), Some(run.texts.get(name)))
        }
    }

    /// The name that an import binds `name` from: `items` of `from pkg import items as legacy`. What is exported as the default
    /// stays under the name it has here.
    // port: src/core/import-index.ts#exportedName@109572e8bb24
    fn exported_name(&self, import: &ImportInfo, name: Text) -> Text {
        let exported = self.cx.own_value(import.aliases(self.cx.run.model()), name).and_then(Text::said);
        exported.filter(|exported| self.cx.run.texts.get(*exported) != "default").unwrap_or(name)
    }
}
