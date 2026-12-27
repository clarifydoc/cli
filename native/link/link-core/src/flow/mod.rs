//! Calls that invoke a value (`src/core/value-flow.ts`), and the types that files take from libraries.

use crate::tables::{InvokeSites, LibraryTypes};
use crate::{Cx, Res};
use link_api::Run;
use model::FunctionInfo;

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}

/// `valueFlowInvokeSites`. The files that have one go into `InvokeSites.files`, in the order of the sites.
pub(crate) fn invoke_sites(_cx: Cx) -> Res<InvokeSites> {
    outside!("value-flow", 289)
}

/// `libraryTypeNamesOf`: a row for each file that has such a type.
pub(crate) fn library_types(_cx: Cx) -> Res<Vec<LibraryTypes>> {
    outside!(24412)
}

/// Whether some file states how values flow. Nothing is made for them where none does.
// port: src/core/value-flow.ts#hasValueFlowFacts@bade91862f7e
pub(crate) fn has_value_flow_facts(run: &Run) -> bool {
    let model = run.model();
    let flows = |function: &FunctionInfo| function.value_flow.is_some_and(|flow| !flow.is_empty());
    run.files().iter().any(|file| {
        file.module_value_flow.is_some_and(|flow| !flow.is_empty())
            || file.functions.of(model).iter().any(flows)
            || file.classes.of(model).iter().any(|class| class.methods.of(model).iter().any(flows))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    #[test]
    fn a_value_flows_in_a_module_a_function_or_a_method() {
        let states = |holds: &str| {
            with_facts(&format!(r#"[{{"filePath":"a.go","language":"go"}},{{"filePath":"b.go","language":"go",{holds}}}]"#), NO_FACTS, has_value_flow_facts)
        };
        const FLOW: &str = r#"[{"kind":"result","call":"run","line":1,"to":{"name":"kit"}}]"#;
        assert!(states(&format!(r#""moduleValueFlow":{FLOW}"#)));
        assert!(states(&format!(r#""functions":[{{"name":"run","valueFlow":{FLOW}}}]"#)));
        assert!(states(&format!(r#""classes":[{{"name":"Club","methods":[{{"name":"run","valueFlow":{FLOW}}}]}}]"#)));
        assert!(!states(r#""moduleValueFlow":[],"functions":[{"name":"run","valueFlow":[]}]"#));
    }
}
