use crate::{Run, Text};
use model::{FileId, ImportInfo, PackageEcosystem};

/// What binds a name in a file: the source of the import, and what that module calls it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NamedImport<'r> {
    pub source: &'r str,
    pub name: &'r str,
}

/// What a language asks while it resolves an import (`ImportResolveContext`): the run, and four questions about what
/// files import and declare.
#[derive(Clone, Copy)]
pub struct ImportCx<'r, 'm> {
    run: &'r Run<'m>,
    packages: bool,
}

impl<'m> std::ops::Deref for ImportCx<'_, 'm> {
    type Target = Run<'m>;

    fn deref(&self) -> &Run<'m> {
        self.run
    }
}

// port: src/core/import-index.ts#importResolveContext@a9947f70b827
impl<'r, 'm> ImportCx<'r, 'm> {
    pub(crate) fn new(run: &'r Run<'m>, packages: bool) -> Self {
        ImportCx { run, packages }
    }

    /// Whether the file declares a function or a class of the name.
    pub fn declares(self, file: FileId, name: &str) -> bool {
        self.find(name).is_some_and(|name| self.run.declares(file, name))
    }

    /// The files that do, in the order of their paths.
    pub fn declared_by(self, name: &str) -> &'r [FileId] {
        self.find(name).map_or(&[], |name| self.run.declared_by(name))
    }

    /// The sources of the imports that name nothing or everything.
    pub fn glob_imports_of(self, file: FileId) -> impl Iterator<Item = &'m str> + 'r
    where
        'm: 'r,
    {
        let run = self.run;
        let everything = self.find("*");
        let all = move |import: &&ImportInfo| {
            let names = run.specifiers(import);
            names.is_empty() && import.include_stem.is_none() || everything.is_some_and(|name| names.has(name))
        };
        run.imports_of(file).iter().filter(all).map(|import| run.text(import.source))
    }

    /// The first import that binds the name to a value.
    pub fn named_import_of(self, file: FileId, name: &str) -> Option<NamedImport<'r>> {
        let (run, name) = (self.run, self.find(name)?);
        let binds = |import: &&ImportInfo| !import.is_type && (run.specifiers(import).has(name) || import.include_stem.is_some_and(|stem| stem == name));
        let import = run.imports_of(file).iter().find(binds)?;
        let own = |aliases: model::Dict<model::Str>| aliases.get(run.model(), run.texts.in_model(name)?).copied();
        let there = import.aliases(run.model()).and_then(own);
        Some(NamedImport { source: run.text(import.source), name: there.map_or(run.texts.get(name), |there| run.text(there)) })
    }

    /// The paths that a file writes as texts of its code.
    pub fn path_references_of(self, file: FileId) -> impl Iterator<Item = &'m str> + 'r
    where
        'm: 'r,
    {
        let run = self.run;
        run.analysis(file).path_references.unwrap_or_default().of(run.model()).iter().map(|path| run.text(*path))
    }

    /// The root of the one package of the name; also `None` where the packages are not known.
    // port: src/core/import-directories.ts#packageRootLookup@021763129ab1
    pub fn package_root(self, ecosystem: PackageEcosystem, name: &str) -> Option<&'r str> {
        if self.packages {
            self.run.package_root(ecosystem, name)
        } else {
            None
        }
    }

    /// The root of the first package of the name, whoever declares or requires it; also `None` where the packages are not
    /// known. A language that asks for one names the registry it imports from (`packagesOfLanguage`).
    pub fn first_package_root(self, ecosystem: PackageEcosystem, name: &str) -> Option<&'r str> {
        if self.packages {
            self.run.first_package_root(ecosystem, name)
        } else {
            None
        }
    }

    /// A text that no fact holds is in no list of names.
    fn find(self, text: &str) -> Option<Text> {
        self.run.texts.find(text)
    }
}
