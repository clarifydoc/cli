//! A link that somebody else made, as the linker has its own.

use crate::Done;
use link_api::Text;
use link_core::{AlsoCall, Cx, Link, LinkForm, Usage};
use model::{FileId, FileRef, Str, SymbolLink, SymbolLinkResolvedBy};

/// The link. What a [`Link`] cannot say is an error: the output would lack it.
pub(crate) fn link_of(cx: Cx, link: &SymbolLink) -> Done<Link> {
    let (model, calls) = (cx.run.model(), &cx.caches.calls);
    let text = |text: Str| Text::from(text);
    let file = |path: Str| -> Done<FileId> {
        let path = model.strings.get(path);
        cx.run.file(path).ok_or_else(|| format!("a pending link names {path}, which has no analysis"))
    };
    let end = |path: FileRef| match path {
        FileRef::File(file) => Ok(file),
        FileRef::Path(path) => file(path),
    };
    let lacks = |what: &str| format!("the pending link of {} has {what}", model.strings.get(link.call_name));

    if link.navigational(model) == Some(false) {
        return Err(lacks("`navigational: false`"));
    }
    let usages = link.via_usage(model).map(|usages| {
        let usage = |usage: &model::UsageSite| -> Done<Usage> {
            let through = usage.through.unwrap_or_default().of(model).iter().map(|at| Ok((file(at.file)?, at.line))).collect::<Done<_>>()?;
            Ok(Usage { file: file(usage.file)?, line: usage.line, through })
        };
        usages.of(model).iter().map(usage).collect::<Done<Vec<_>>>()
    });
    let also = |call: &model::SymbolLinkAlsoAt| AlsoCall { line: call.line, column: call.column, confidence: call.confidence };
    let resolved_by_text = match link.resolved_by(model) {
        None => false,
        Some(SymbolLinkResolvedBy::Text) => true,
        Some(_) => return Err(lacks("a `resolvedBy` that is not of the text")),
    };
    Ok(Link {
        source_symbol: text(link.source_symbol),
        source_line: link.source_line,
        call_name: text(link.call_name),
        target_file: end(link.target_file)?,
        target_symbol: text(link.target_symbol),
        target_line: link.target_line,
        strategy: link.strategy.ok_or_else(|| lacks("no strategy"))?,
        relation: link.relation.ok_or_else(|| lacks("no relation"))?,
        confidence: link.confidence,
        source_column: link.source_column,
        target_column: link.target_column(model),
        via_type: link.via_type(model).map(text),
        via_type_file: link.via_type_file(model).map(file).transpose()?,
        via_macro: link.via_macro(model).map(text),
        via_usage: usages.transpose()?.map(|usages| calls.keep_usages(usages.into())),
        type_args: link.type_args(model).map(|types| calls.keep_type_arguments(types.of(model).iter().map(|of| of.map(text)).collect())),
        declared: link.declared(model).is_some(),
        chosen: link.chosen(model).is_some(),
        entry: link.entry(model).is_some(),
        jump: link.jump(model).is_some(),
        form: LinkForm::General,
        own_instance: link.own_instance(model).is_some(),
        navigational: link.navigational(model).is_some(),
        overload: link.overload(model).is_some(),
        overloads_fit: link.overloads_fit(model),
        decorator: link.decorator(model).map(text),
        twin: link.twin(model).map(text),
        call_columns: link.call_columns(model).map(|columns| calls.keep_columns(columns.of(model))),
        also_at: link.also_at(model).map(|others| calls.keep_also_at(others.of(model).iter().map(also).collect())),
        resolved_by_text,
        ..Link::blank(end(link.source_file)?)
    })
}
