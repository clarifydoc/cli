//! The names that stand for any type in a file.

use crate::name_set::NameSet;
use crate::Cx;
use link_api::Text;
use model::{FileId, Str};
use std::rc::Rc;

impl Cx<'_, '_> {
    /// The names of the type parameters that the classes and functions of the file declare, and the parameters of its templates.
    // port: src/core/symbol-linker.ts#typeParameterNamesOf@0a16e96bdd38
    pub(crate) fn type_parameter_names_of(self, file: FileId) -> Rc<NameSet> {
        self.caches
            .rules
            .names
            .type_parameters
            .of(self.run, file, || {
                let (model, analysis) = (self.run.model(), self.run.analysis(file));
                let mut names: Vec<Str> = analysis.template_parameter_names(model).unwrap_or_default().of(model).to_vec();
                let mut add = |stated: Option<model::List<Str>>| names.extend(stated.unwrap_or_default().of(model).iter().copied());
                for function in analysis.functions.of(model) {
                    add(function.type_parameter_names(model));
                }
                for class in analysis.classes.of(model) {
                    add(class.type_parameters(model));
                    add(class.type_parameter_names(model));
                    class.methods.of(model).iter().for_each(|method| add(method.type_parameter_names(model)));
                }
                Rc::new(names.into_iter().map(Text::from).collect())
            })
            .clone()
    }
}
