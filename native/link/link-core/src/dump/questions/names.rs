//! Questions about what a name means at a place.

use super::{Params, Question};
use crate::calls::Via;
use crate::Place;

/// The function that the parameters 1 to 3 name.
fn place(asked: Params) -> Place {
    Place { file: asked.file(1), symbol: asked.text(2), consumer: asked.text(3) }
}

pub(super) fn question(name: &str) -> Option<Question> {
    let question: Question = match name {
        "scopedName" => |cx, asked, answer| {
            let mut branches = Vec::new();
            let wanted = asked.flag_or_none(6).map(|_| &mut branches);
            let point = cx.scoped_name(place(asked), asked.text(4), asked.number_or_none(5).unwrap_or(0), wanted)?;
            answer.point(point.as_ref())?;
            answer.points(asked, 6, &branches)
        },
        "typeRefFor" => |cx, asked, answer| {
            let around = asked.within_or_none(3).map(|(file, symbol)| move || cx.namespace_scope(file, symbol));
            let scope = around.as_ref().map(|scope| scope as _);
            let found = cx.type_ref_for(asked.text(0), asked.file(1), asked.text(2), scope, asked.told_text(4))?;
            answer.record(found, |record, of| record.text("typeName", of.class.name).file("typeFile", of.class.file).flag("byOwner", of.by_owner))
        },
        "dealias" => |cx, asked, answer| {
            let mut via = Via { steps: Some(Vec::new()), ..Via::default() };
            let name = cx.dealias(asked.text(0), asked.file(1), Some(&mut via))?;
            answer.text(name)?;
            answer.via(asked, 2, (via.file, via.written, &via.steps.unwrap_or_default()))
        },
        "nestedTypeRef" => |cx, asked, answer| {
            let found = cx.nested_type_ref(asked.text(0), asked.text(1), asked.file(2), asked.flag_or_none(3).unwrap_or(true))?;
            answer.record(found, |record, of| record.text("typeName", of.class.name).file("typeFile", of.class.file).text("scope", of.scope))
        },
        "moduleBindingPoint" => |cx, asked, answer| {
            let point = cx.module_binding_point(asked.file(1), asked.text(2), asked.text(3), asked.number_or_none(4))?;
            answer.point(point.as_ref())
        },
        "inScopeModuleBindings" => |cx, asked, answer| {
            let found = cx.in_scope_module_bindings(asked.file(0), asked.text(1))?;
            let bindings: Vec<_> = found.iter().map(|found| (found.holder, found.binding.of(cx.run.model()))).collect();
            answer.bindings(&bindings)
        },
        "initializerPoint" => |cx, asked, answer| {
            let point = cx.initializer_point(place(asked), asked.initializer(4), asked.number(5))?;
            answer.point(point.as_ref())
        },
        "fieldDeclaredType" => |cx, asked, answer| {
            let class = asked.point(0);
            let found = cx.field_declared_type((class.type_name, class.type_file), asked.text(1), asked.flag_or_none(2).unwrap_or(true))?;
            answer.record(found, |record, of| record.text("type", of.text).file("file", of.file))
        },
        "localFactoryBinding" => |cx, asked, answer| {
            let made = cx.local_factory_binding(asked.file(0), asked.text(1), asked.text(2))?;
            answer.record(made, |record, made| record.text("factory", made.factory).text("source", made.source))
        },
        _ => return None,
    };
    Some(question)
}
