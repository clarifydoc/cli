//! Where the reader of a name stands.

use crate::languages::imports_share_scope;
use crate::type_files::namespaced::NamespaceScope;
use crate::{Cx, Res, TypeRef};
use link_api::Text;
use link_shared::written::is_name;
use model::{FileId, ImportInfo};

impl<'m> Cx<'_, 'm> {
    /// The namespaces that the code of the function stands in, the innermost first, and those that the file takes the names of
    /// by a `using` (a namespace, or one name of it).
    // port: src/core/symbol-linker.ts#namespaceScope@c072df68fa5f
    pub(crate) fn namespace_scope(self, file: FileId, symbol: Text) -> Res<NamespaceScope> {
        let (run, model) = (self.run, self.run.model());
        let caller = self.enclosing_callable(file, symbol)?.map(|caller| caller.of(model));
        let of_caller = caller.and_then(|caller| caller.namespace(model).or_else(|| caller.scope_namespace(model)));
        let of_owner = || {
            let owner = run.texts.get(symbol).split_once('.').map(|(owner, _)| owner).filter(|owner| !owner.is_empty() && !owner.starts_with("route:"));
            let class = self.class_info(TypeRef { name: run.texts.find(owner?)?, file })?;
            run.class_namespace(class).or_else(|| class.scope_namespace(model).map(Text::from))
        };
        let own = of_caller.map(Text::from).or_else(of_owner).map_or("", |namespace| run.texts.get(namespace));
        let mut chain = Vec::new();
        let mut around = Some(own).filter(|own| !own.is_empty());
        while let Some(namespace) = around {
            chain.push(run.texts.keep(namespace));
            around = namespace.rsplit_once("::").map(|(around, _)| around);
        }
        let usings = self.caches.rules.names.usings.of_or_try(file, || {
            let sources = self.visible_imports(file)?.into_iter().map(|import| run.text(import.source));
            let paths = sources.map(|source| source.strip_prefix("::").unwrap_or(source)).filter(|path| path.split("::").all(is_name));
            Res::Ok(paths.map(|path| run.texts.keep(path)).collect())
        })?;
        Ok(NamespaceScope { chain: chain.into(), usings: usings.clone() })
    }

    /// The imports whose names the code of the file sees: its own and, where an import puts the names of a file in scope, those
    /// of every file that it includes, so that a `using` in a shared header counts for those that include it.
    // port: src/core/symbol-linker.ts#visibleImports@f2457ba06495
    pub(crate) fn visible_imports(self, file: FileId) -> Res<Vec<&'m ImportInfo>> {
        let run = self.run;
        let language = run.language_of(file);
        let mut imports: Vec<&ImportInfo> = run.imports_of(file).iter().collect();
        if imports_share_scope(run, language) {
            let included = self.include_closure(file)?.rows().iter().map(|(included, ())| *included);
            for included in included.filter(|included| *included != file && run.language_of(*included) == language) {
                imports.extend(run.imports_of(included));
            }
        }
        Ok(imports)
    }
}
