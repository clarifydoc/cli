use crate::{CallInfo, CallInfoKind, Rare, Str};

impl CallInfo {
    /// A call that no code writes: `{ name: "", kind: "internal", target: null, line: 0 }`. A rule that asks about a name
    /// without a call of its own states name and line beside it.
    pub const UNWRITTEN: CallInfo = CallInfo {
        name: Str::EMPTY,
        kind: CallInfoKind::Internal,
        target: None,
        line: 0,
        column: None,
        confidence: None,
        member: None,
        module_member: None,
        read: None,
        receiver_type: None,
        arg_count: None,
        arg_count_approximate: None,
        rare: Rare::NONE,
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Model;

    #[test]
    fn a_call_that_no_code_writes_says_nothing_more() {
        let (model, call) = (Model::default(), CallInfo::UNWRITTEN);
        assert_eq!((model.strings.get(call.name), call.line, call.via(&model), call.arg_kinds(&model).is_some()), ("", 0, None, false));
    }
}
