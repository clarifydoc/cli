//! The functions of a file, those of its classes behind its own.

use crate::groups::Groups;
use crate::Cx;
use link_api::{PerFile, Text};
use model::{ClassInfo, FileId, FunctionInfo, Id};

/// The functions of each file by the symbol of each.
pub(super) type Cache = PerFile<Groups<Id<FunctionInfo>>>;

impl<'r, 'm> Cx<'r, 'm> {
    /// Every function of the file, then the methods of its classes.
    // port: src/core/route-liveness.ts#functionsOf@3fe6dba6e78d
    pub(in crate::tail) fn functions_of(self, file: FileId) -> impl Iterator<Item = Id<FunctionInfo>> + use<'m> {
        let (model, analysis) = (self.run.model(), self.run.analysis(file));
        analysis.functions.ids().chain(analysis.classes.of(model).iter().flat_map(|class| class.methods.ids()))
    }

    /// The same functions, each behind its symbol (`play`, `Match.play`) and in front of the class that it is a method of.
    pub(in crate::tail) fn symbols_of(self, file: FileId) -> impl Iterator<Item = (Text, Id<FunctionInfo>, Option<Id<ClassInfo>>)> + use<'r, 'm> {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(file);
        let own = analysis.functions.ids().map(|id| (id.of(model).name.into(), id, None));
        let of_classes = analysis.classes.ids().flat_map(move |class| {
            let name = run.class_name(class.of(model));
            class.of(model).methods.ids().map(move |id| (run.texts.member(name, id.of(model).name), id, Some(class)))
        });
        own.chain(of_classes)
    }

    /// The functions that the file has under the symbol (`play`, `Match.play`), in the order of [`Cx::functions_of`]: several are
    /// overloads, or namesakes in several scopes.
    // port: src/core/symbol-linker.ts#functionsBySymbol@93ee5e7c02a7
    pub(in crate::tail) fn functions_by_symbol(
        self,
        file: FileId,
        symbol: Text,
    ) -> impl DoubleEndedIterator<Item = Id<FunctionInfo>> + ExactSizeIterator + Clone + 'r {
        let rows = || self.symbols_of(file).map(|(symbol, id, _)| (symbol, id)).collect();
        self.caches.tail.functions.of(self.run, file, || Groups::new(rows())).of(symbol)
    }
}
