//! A function or a method, and how it stands in the analysis.

use std::borrow::Cow;

use model::Writer;

use super::call::CallList;
use super::flow::Flow;
use super::keys::{flag, names, text, text_list};
use crate::records::{write_record, Record};

/// The name of the function that stands for what a file runs outside of its functions.
pub const SETUP: &str = "<setup>";

/// A parameter.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Param<'t> {
    pub name: Cow<'t, str>,
    pub of: Option<Cow<'t, str>>,
    /// The name is only a part of the value that has the type. The analysis does not say it.
    pub is_part: bool,
    pub default: Option<Cow<'t, str>>,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Function<'t> {
    pub name: Cow<'t, str>,
    pub params: Vec<Param<'t>>,
    pub return_type: Option<Cow<'t, str>>,
    pub is_exported: bool,
    pub is_async: bool,
    /// The attributes above it.
    pub decorators: Vec<Cow<'t, str>>,
    pub calls: CallList<'t>,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
    pub flow: Vec<Flow<'t>>,
    pub responses: Vec<Response<'t>>,
    pub request_access: Vec<RequestAccess<'t>>,
    pub generic: Option<Generic<'t>>,
    pub type_parameters: Vec<Cow<'t, str>>,
    pub pointer_receiver: bool,
    /// The names that it binds itself.
    pub bound_names: Vec<Cow<'t, str>>,
    pub locals: Vec<Local<'t>>,
    /// They were there before the type around it was read: the TypeScript writes them there.
    pub locals_first: bool,
    /// Its type parameters and names were told before the part of the project that can call it: the TypeScript writes them
    /// there.
    pub restricted_late: bool,
    /// The names of its types were found behind what it stores and reads.
    pub type_parameters_late: bool,
    /// It was read of the lines of a type first, and its flow of a tree at last.
    pub flow_last: bool,
    /// The lines of the type gave it none: they stand behind its flow.
    pub locals_last: bool,
    /// The interface that it is a member of, as the type that implements it writes it.
    pub implements: Option<Cow<'t, str>>,
    /// The part of the project that can call it.
    pub restricted_to: Option<Cow<'t, str>>,
    pub field_writes: Vec<FieldUse<'t>>,
    pub field_reads: Vec<FieldUse<'t>>,
    /// The condition under which it is built.
    pub built_if: Option<Cow<'t, str>>,
    /// An interface says what it does where a type does not.
    pub has_default_body: bool,
    pub test: Option<Test<'t>>,
    pub declared_return: Option<Cow<'t, str>>,
    /// The declared type was there before the rest was read, as a method that an interface asks for has it: the TypeScript
    /// writes it there.
    pub declared_first: bool,
    pub untyped_locals: Vec<Cow<'t, str>>,
    pub returns_text: Option<Cow<'t, str>>,
    /// The sentence that the comment above it says.
    pub doc: Option<String>,
    /// The address that it builds: `/clubs/{id}` of its parameter `id`.
    pub url_template: Option<String>,
}

/// Its type parameters, and what its parameters are written as.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Generic<'t> {
    pub type_params: Vec<Cow<'t, str>>,
    pub params: Vec<Option<Cow<'t, str>>>,
}

/// A name of a function's body and what is known of its type (`FunctionInfo.localTypes`).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Local<'t> {
    pub name: Cow<'t, str>,
    /// Empty where only `from`, `alias_of` or `element_of` says it.
    pub of: Cow<'t, str>,
    /// The call whose result it holds.
    pub from: Option<Cow<'t, str>>,
    /// It is what a literal has it for, or a guess.
    pub soft: bool,
    pub is_element: bool,
    pub is_member: bool,
    pub alias_of: Option<Cow<'t, str>>,
    pub element_of: Option<Cow<'t, str>>,
    pub type_arguments: Vec<Cow<'t, str>>,
    pub argument_types: Option<Vec<Option<Cow<'t, str>>>>,
    pub received: bool,
    /// The call gives it in a result that is taken apart.
    pub awaited: bool,
}

/// A field that a function reads or writes.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct FieldUse<'t> {
    pub member: Cow<'t, str>,
    pub receiver: Cow<'t, str>,
    pub line: u32,
    /// The receiver is a variable of the package.
    pub in_package: bool,
}

/// What a handler answers with.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Response<'t> {
    pub status: Option<u32>,
    pub keys: Option<Vec<Cow<'t, str>>>,
    pub of: Option<Cow<'t, str>>,
}

/// What a handler reads of a request.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct RequestAccess<'t> {
    pub name: Cow<'t, str>,
    pub of: Option<Cow<'t, str>>,
    pub binding: &'static str,
}

/// What a function is of a test.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Test<'t> {
    pub title: Cow<'t, str>,
    pub path: Vec<Cow<'t, str>>,
    pub kind: &'static str,
    pub scope: Option<&'static str>,
}

impl<'t> Function<'t> {
    pub fn new(name: impl Into<Cow<'t, str>>, line: u32, end_line: u32) -> Self {
        Function { name: name.into(), line, end_line, is_exported: true, ..Function::default() }
    }

    /// What the file runs outside of its functions.
    pub fn setup(calls: CallList<'t>) -> Self {
        Function { is_exported: false, calls, ..Function::new(SETUP, 1, 1) }
    }

    /// The lines of its body, by their places from 0: the ones behind that of its name.
    pub fn body_rows(&self, count: usize) -> std::ops::Range<usize> {
        let from = (self.line as usize).min(count);
        from..(self.end_line as usize).clamp(from, count)
    }
}

fn maybe_texts(out: &mut Writer, values: &[Option<Cow<str>>]) {
    out.list(values, |out, value| out.text_or_null(value.as_deref()));
}

impl Record for Param<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(&self.name);
        out.key("type").text_or_null(self.of.as_deref());
        out.key("defaultValue").text_or_null(self.default.as_deref());
    }
}

impl Record for Local<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(&self.name);
        out.key("type").text(&self.of);
        text(out, "from", self.from.as_deref());
        flag(out, "soft", self.soft);
        flag(out, "element", self.is_element);
        flag(out, "member", self.is_member);
        text(out, "aliasOf", self.alias_of.as_deref());
        text(out, "elementOfType", self.element_of.as_deref());
        names(out, "typeArgs", &self.type_arguments);
        if let Some(types) = &self.argument_types {
            maybe_texts(out.key("argTypes"), types);
        }
        flag(out, "received", self.received);
        flag(out, "awaited", self.awaited);
    }
}

impl Record for FieldUse<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("member").text(&self.member);
        out.key("receiver").text(&self.receiver);
        out.key("line").whole(self.line.into());
        flag(out, "package", self.in_package);
    }
}

impl Record for Response<'_> {
    fn write(&self, out: &mut Writer) {
        match self.status {
            Some(status) => out.key("status").whole(status.into()),
            None => out.key("status").null(),
        }
        if let Some(keys) = &self.keys {
            text_list(out.key("keys"), keys);
        }
        text(out, "type", self.of.as_deref());
    }
}

impl Record for RequestAccess<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(&self.name);
        out.key("type").text_or_null(self.of.as_deref());
        out.key("binding").text(self.binding);
    }
}

impl Record for Function<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(&self.name);
        out.key("params").list(&self.params, write_record);
        out.key("returnType").text_or_null(self.return_type.as_deref());
        if self.declared_first {
            text(out, "declaredReturnType", self.declared_return.as_deref());
        }
        out.key("isAsync").boolean(self.is_async);
        out.key("isExported").boolean(self.is_exported);
        text_list(out.key("decorators"), &self.decorators);
        out.key("calls").list(&self.calls.list, write_record);
        out.key("line").whole(self.line.into());
        out.key("endLine").whole(self.end_line.into());
        if !self.flow_last {
            out.some_list("valueFlow", &self.flow, write_record);
        }
        out.some_list("responses", &self.responses, write_record);
        out.some_list("requestAccess", &self.request_access, write_record);
        if let Some(generic) = &self.generic {
            out.key("generic").object(|out| {
                text_list(out.key("typeParams"), &generic.type_params);
                maybe_texts(out.key("params"), &generic.params);
            });
        }
        if self.locals_first {
            out.some_list("localTypes", &self.locals, write_record);
        }
        text(out, "traitImpl", self.implements.as_deref());
        if !self.restricted_late {
            text(out, "restrictedTo", self.restricted_to.as_deref());
        }
        if !self.type_parameters_late {
            names(out, "typeParameterNames", &self.type_parameters);
        }
        flag(out, "pointerReceiver", self.pointer_receiver);
        names(out, "boundNames", &self.bound_names);
        if !self.locals_first && !self.locals_last {
            out.some_list("localTypes", &self.locals, write_record);
        }
        if self.restricted_late {
            text(out, "restrictedTo", self.restricted_to.as_deref());
        }
        out.some_list("fieldWrites", &self.field_writes, write_record);
        out.some_list("fieldReads", &self.field_reads, write_record);
        text(out, "cfg", self.built_if.as_deref());
        if self.type_parameters_late {
            names(out, "typeParameterNames", &self.type_parameters);
        }
        flag(out, "defaultBody", self.has_default_body);
        if self.flow_last {
            out.some_list("valueFlow", &self.flow, write_record);
        }
        if self.locals_last {
            out.some_list("localTypes", &self.locals, write_record);
        }
        if let Some(test) = &self.test {
            out.key("testCase").object(|out| {
                out.key("title").text(&test.title);
                text_list(out.key("path"), &test.path);
                out.key("kind").text(test.kind);
                text(out, "scope", test.scope);
            });
        }
        if !self.declared_first {
            text(out, "declaredReturnType", self.declared_return.as_deref());
        }
        names(out, "untypedLocals", &self.untyped_locals);
        text(out, "returnsString", self.returns_text.as_deref());
        text(out, "urlTemplate", self.url_template.as_deref());
        text(out, "doc", self.doc.as_deref());
    }
}
