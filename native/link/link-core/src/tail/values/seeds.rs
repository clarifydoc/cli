//! What a name means that a value is set to.

use super::host::{FlowHost, HeldTarget};
use crate::basics::names::without_parameters;
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::{CallInfoKind, FileId, FunctionInfo, FunctionInfoVisibility, Id, Num};

impl FlowHost<'_, '_, '_> {
    /// The function that a name means where the scope `symbol` of the file writes it on the line. No name is guessed. `within` is
    /// the function of the symbol that holds the name, where that is one of several on a line. The answer says nothing of an
    /// overload.
    ///
    /// It is `resolveSeed` of `valueFlowLinks`.
    pub(in crate::tail) fn resolve_seed(&self, file: FileId, symbol: Text, name: Text, line: u32, within: Option<Id<FunctionInfo>>) -> Res<Option<HeldTarget>> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let written = run.texts.get(name);
        let own = |function: Id<FunctionInfo>, column| Ok(Some(HeldTarget::at(file, function.of(model).name.into(), function.of(model).line, column)));
        let mut named = cx.functions_named(file, name);
        // A function in place that a value holds (`<toast.action@17>`) is the file's own of that name.
        if written.starts_with('<') {
            if let Some(first) = named.next() {
                return own(first, None);
            }
        }
        // A function nested in the one that sets the value (`def make(): def _handler(): …; return _handler`) is that one, never
        // a namesake that another function of the file nests. The nested functions of a twin begin on its own line: its columns
        // say which are its.
        let host = if is_name(written) { within.or_else(|| cx.enclosing_callable(file, symbol)) } else { None };
        if let Some(host) = host {
            let outer = host.of(model);
            let below = |inner: &FunctionInfo| inner.line > outer.line && inner.end_line <= outer.end_line;
            let mut nested = named.filter(|inner| if within.is_some() { holds_by_column(cx, host, *inner) } else { below(inner.of(model)) });
            if let (Some(only), None) = (nested.next(), nested.next()) {
                return own(only, column_of(cx, only).filter(|_| within.is_some()));
            }
        }
        let column = within.map(|within| if line == within.of(model).line { within.of(model).column(model) } else { Num::new(0) });
        let mut site = Site { column: column.flatten(), ..Site::unwritten(file, symbol, name, line) };
        let head = written.split(['.', ':']).next().unwrap_or("");
        if let Some(head) = run.texts.find(head).filter(|_| is_name(head)) {
            let imports = cx.imports_at_line(file, Some(line));
            let binds = |import| imports.lists(run, import, head) || cx.own_value(import.aliases(model), head).is_some();
            let import = imports.iter().find(|import| !import.is_type && import.executes(model).is_none() && binds(import));
            if let Some(import) = import {
                site = Site { kind: CallInfoKind::CrossFile, target: Some(import.source.into()), ..site };
            }
        }
        let Some(link) = cx.resolve_passed_name(site, 0)? else { return Ok(None) };
        // Reading a property runs it: what the name then holds is the value of the property.
        let is_property = || {
            let member = cx.member_declared_at(link.target_file, link.target_symbol, link.target_line);
            member.is_some_and(|member| member.of(model).property(model).is_some())
        };
        if run.states(run.language_of(file), |facts| facts.property_is_getter) && is_property() {
            return Ok(None);
        }
        let line = visible_seed_overload(cx, file, symbol, &link);
        Ok(Some(HeldTarget::at(link.target_file, link.target_symbol, line, link.target_column.map(Num::get))))
    }
}

/// `/^[\w$]+$/`.
fn is_name(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$'))
}

fn column_of(cx: Cx, function: Id<FunctionInfo>) -> Option<u32> {
    let model = cx.run.model();
    function.of(model).column(model).map(Num::get)
}

/// Whether the inner function is written inside the outer one, by the columns that both state where they share a line.
// port: src/core/symbol-linker.ts#holdsByColumn@6403ae9ef9a5
fn holds_by_column(cx: Cx, outer: Id<FunctionInfo>, inner: Id<FunctionInfo>) -> bool {
    let model = cx.run.model();
    let ends = |function: Id<FunctionInfo>| function.of(model).end_column(model).map(Num::get);
    let (out, within) = (outer.of(model), inner.of(model));
    if inner == outer || within.line < out.line || within.end_line > out.end_line {
        return false;
    }
    let after_start = || column_of(cx, inner).zip(column_of(cx, outer)).is_some_and(|(inner, outer)| inner > outer);
    let before_end = || ends(outer).is_some_and(|outer| ends(inner).is_some_and(|inner| inner <= outer));
    (within.line > out.line || after_start()) && (within.end_line < out.end_line || before_end())
}

/// The line that a function which is named as a value reaches. What names it outside the class of the target (another file that
/// holds no part of it, in no member of it) never means a private overload: where the name rests on one, and one alone of the
/// overloads is not private, that is the value. Inside the class it stays what it named.
// port: src/core/symbol-linker.ts#visibleSeedOverload@db8353b0b503
fn visible_seed_overload(cx: Cx, file: FileId, symbol: Text, link: &Link) -> u32 {
    let (run, model) = (cx.run, cx.run.model());
    let bare = without_parameters(run.texts.get(link.target_symbol));
    let Some((owner, name)) = bare.rsplit_once('.').filter(|(owner, _)| link.target_file != file && !owner.is_empty()) else { return link.target_line };
    let owned = |file: FileId| run.analysis(file).classes.of(model).iter().filter(|class| run.texts.get(run.class_name(class)) == owner);
    let in_owner = crate::shape::behind(run.texts.get(symbol), owner).is_some();
    if in_owner || owned(file).next().is_some() {
        return link.target_line;
    }
    let is_private = |method: &&FunctionInfo| method.visibility.flatten() == Some(FunctionInfoVisibility::Private);
    let methods = owned(link.target_file).flat_map(|class| class.methods.of(model)).filter(|method| run.text(method.name) == name);
    if !methods.clone().any(|method| method.line == link.target_line && is_private(&method)) {
        return link.target_line;
    }
    let mut visible = methods.filter(|method| !is_private(method));
    match (visible.next(), visible.next()) {
        (Some(only), None) => only.line,
        _ => link.target_line,
    }
}
