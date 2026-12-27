//! What a file defines under a name for who reads it from outside the function around it.

use super::callable_nesting::{NestedScopes, ScopeNode};
use crate::{Cx, Res, SymbolDef};
use link_api::Text;
use model::{FileId, FunctionInfoReturnedMembersKind, Model, ValueFlowFact};

impl<'r> Cx<'r, '_> {
    /// What the file defines under the name for who reads it as a member (`this.kick()`) or, with `imported`, for who imports
    /// it. A function that stands inside another one is neither, and the last one of the name that does not stands for it. On
    /// `this` a nested function is a member all the same where the one around it returns it in an object or stores it there.
    // port: src/core/symbol-linker.ts#memberSymbolIn@86abc14da728
    pub(crate) fn member_symbol_in(self, file: FileId, name: Text, imported: bool) -> Res<Option<&'r SymbolDef>> {
        let model = self.run.model();
        let Some(def) = self.symbol_in(file, name)? else { return Ok(None) };
        let Some(scopes) = self.nested_scopes_of(file) else { return Ok(Some(def)) };
        let named = || scopes.by_name.of(def.name).map(|at| &scopes.nodes[at as usize]);
        let of_def = || named().filter(|node| node.function.of(model).line == def.line);
        let is_inner = |node: &&ScopeNode| {
            let inside = node.parent.is_some() || node.function.of(model).iife_local(model).is_some();
            inside && (imported || !returned_as_member(model, scopes, node))
        };
        if !of_def().any(|node| is_inner(&node)) || !imported && of_def().any(|node| self.stored_on_receiver(scopes, node)) {
            return Ok(Some(def));
        }
        let outer = named().rfind(|node| !is_inner(node));
        outer.map(|node| self.definition_of_function(file, node.function)).transpose()
    }

    /// Whether the function around this one stores it on its receiver under its own name (`self.kick = kick`). Then a method
    /// beside it names it by `self.kick`.
    // port: src/core/symbol-linker.ts#storedOnReceiver@c0241a6b9775
    fn stored_on_receiver(self, scopes: &NestedScopes, node: &ScopeNode) -> bool {
        let model = self.run.model();
        let Some(holder) = node.parent.map(|at| scopes.nodes[at as usize].function.of(model)) else { return false };
        let name = node.function.of(model).name;
        holder.value_flow.unwrap_or_default().of(model).iter().any(|fact| {
            let ValueFlowFact::Copy(copy) = fact else { return false };
            let [from, to] = [copy.of(model).from, copy.of(model).to].map(|cell| cell.of(model));
            let of_local = from.name == name && from.member.is_none() && from.module(model).is_none();
            of_local && matches!(self.run.text(to.name), "this" | "self") && to.member == Some(name)
        })
    }
}

/// Whether the function around this one returns it as a member of an object, written there or named (`return { kick }`).
// port: src/core/symbol-linker.ts#returnedAsMember@e9a866157366
fn returned_as_member(model: &Model, scopes: &NestedScopes, node: &ScopeNode) -> bool {
    let Some(holder) = node.parent.map(|at| scopes.nodes[at as usize].function.of(model)) else { return false };
    let members = holder.returned_members(model).or(holder.returned_listed(model)).unwrap_or_default().of(model);
    let name = node.function.of(model).name;
    members.iter().any(|member| match member.kind {
        FunctionInfoReturnedMembersKind::Inline => member.key == name,
        FunctionInfoReturnedMembersKind::Function => member.local.unwrap_or(member.key) == name,
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use crate::tests::{function, list, with_run, Given};

    fn lines(functions: &[String], names: [&str; 3], imported: bool) -> [Option<u32>; 3] {
        with_run(Given { files: &[("club.ts", &list("functions", functions))], ..Given::default() }, |cx| {
            let file = cx.file_of("club.ts");
            names.map(|name| cx.member_symbol_in(file, cx.name(name), imported).unwrap().map(|def| def.line))
        })
    }

    #[test]
    fn a_function_inside_another_is_no_member() {
        let functions = [
            function("train", [1, 9], ""),
            function("warm", [2, 3], ""),
            function("cool", [20, 21], ""),
            function("cool", [30, 31], ""),
            function("start", [40, 41], r#""iifeLocal":true"#),
        ];
        for imported in [false, true] {
            assert_eq!(lines(&functions, ["train", "warm", "none"], imported), [Some(1), None, None]);
            assert_eq!(lines(&functions, ["cool", "start", "none"], imported)[1], None);
        }
        assert_eq!(lines(&functions[..1], ["train", "warm", "none"], true), [Some(1), None, None], "a file where nothing nests");
    }

    /// The index holds the last function of a name, so the one inside is written last.
    #[test]
    fn the_last_function_outside_stands_for_the_one_inside() {
        let functions = [function("cool", [1, 2], ""), function("cool", [3, 4], ""), function("train", [10, 19], ""), function("cool", [11, 12], "")];
        let expected = with_run(Given { files: &[("club.ts", &list("functions", &functions))], ..Given::default() }, |cx| {
            let (file, name) = (cx.file_of("club.ts"), cx.name("cool"));
            assert_eq!(cx.symbol_in(file, name).unwrap().map(|def| def.line), Some(11), "what the index holds");
            let def = *cx.member_symbol_in(file, name, false).unwrap().unwrap();
            (def.line, cx.rest_of(def).end_line)
        });
        assert_eq!(expected, (3, 4));
    }

    #[test]
    fn what_its_holder_hands_out_on_an_object_is_a_member_there() {
        let holder = |more: &str| [function("train", [1, 9], more), function("warm", [2, 3], ""), function("cool", [4, 5], "")];
        let of = |more: &str, imported: bool| lines(&holder(more), ["warm", "cool", "train"], imported)[..2].to_vec();
        let member = |rows: &str| format!(r#""returnedMembers":[{rows}]"#);
        let inline = member(r#"{"key":"warm","kind":"inline"},{"key":"cool","kind":"value"}"#);
        assert_eq!([of(&inline, false), of(&inline, true)], [vec![Some(2), None], vec![None, None]]);
        assert_eq!(of(&member(r#"{"key":"up","kind":"function","local":"warm"},{"key":"cool","kind":"function"}"#), false), [Some(2), Some(4)]);
        assert_eq!(of(&member(r#"{"key":"warm","kind":"function","local":"cool"}"#), false), [None, Some(4)]);
        assert_eq!(of(r#""returnedListed":[{"key":"warm","kind":"inline"}]"#, false), [Some(2), None]);

        let copy = |from: &str, to: &str| format!(r#""valueFlow":[{{"kind":"copy","from":{{{from}}},"to":{{{to}}},"line":6}}]"#);
        let stored = copy(r#""name":"warm""#, r#""name":"self","member":"warm""#);
        assert_eq!([of(&stored, false), of(&stored, true)], [vec![Some(2), None], vec![None, None]]);
        assert_eq!(of(&copy(r#""name":"warm""#, r#""name":"this","member":"warm""#), false)[0], Some(2));
        for (from, to) in [
            (r#""name":"warm""#, r#""name":"self","member":"up""#),
            (r#""name":"warm""#, r#""name":"club","member":"warm""#),
            (r#""name":"warm","member":"up""#, r#""name":"self","member":"warm""#),
            (r#""name":"warm","module":true"#, r#""name":"self","member":"warm""#),
            (r#""name":"cool""#, r#""name":"self","member":"warm""#),
        ] {
            assert_eq!(of(&copy(from, to), false)[0], None, "{from} {to}");
        }
    }
}
