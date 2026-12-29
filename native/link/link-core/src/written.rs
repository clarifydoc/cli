//! What a run gives, as JSON: the keys of an object in the order of the literal that makes it in the TypeScript.

use crate::{AlsoAt, Cx, LibraryTypes, Link, LinkForm};
use link_api::Text;
use model::{write_literal, Confidence, FileId, Kind, Num, Value, Writer};

/// An object that is being written.
pub struct Fields<'w, 'r, 'm> {
    w: &'w mut Writer,
    cx: Cx<'r, 'm>,
}

impl<'w, 'r, 'm> Fields<'w, 'r, 'm> {
    pub fn of(w: &'w mut Writer, cx: Cx<'r, 'm>) -> Self {
        w.open(Kind::Object);
        Fields { w, cx }
    }

    pub fn end(self) {
        self.w.close(Kind::Object);
    }

    /// Where the value of this key is written, whatever it is.
    pub fn value(&mut self, key: &str) -> &mut Writer {
        self.w.key(key);
        self.w
    }

    pub fn text(&mut self, key: &str, text: impl Into<Option<Text>>) {
        if let Some(text) = text.into() {
            let texts = &self.cx.run.texts;
            self.value(key).text(texts.get(text));
        }
    }

    pub fn file(&mut self, key: &str, file: impl Into<Option<FileId>>) {
        if let Some(file) = file.into() {
            let run = self.cx.run;
            self.value(key).text(run.path(file));
        }
    }

    pub fn number(&mut self, key: &str, number: impl Into<Option<u32>>) {
        if let Some(number) = number.into() {
            self.value(key).whole(number.into());
        }
    }

    /// A flag is `true` or not there.
    pub fn flag(&mut self, key: &str, is: bool) {
        if is {
            self.value(key).boolean(true);
        }
    }

    pub fn list<T>(&mut self, key: &str, of: impl IntoIterator<Item = T>, item: impl FnMut(&mut Writer, T)) {
        list(self.value(key), of, item);
    }

    fn confidence(&mut self, confidence: Option<Confidence>) {
        if let Some(confidence) = confidence {
            write_literal(self.value("confidence"), confidence.literal());
        }
    }
}

pub fn list<T>(w: &mut Writer, of: impl IntoIterator<Item = T>, mut item: impl FnMut(&mut Writer, T)) {
    w.open(Kind::List);
    for one in of {
        w.item();
        item(w, one);
    }
    w.close(Kind::List);
}

/// A list of two that are not alike.
pub fn two(w: &mut Writer, first: impl FnOnce(&mut Writer), second: impl FnOnce(&mut Writer)) {
    w.open(Kind::List);
    w.item();
    first(w);
    w.item();
    second(w);
    w.close(Kind::List);
}

impl Link {
    /// The link: a field that is absent is left out.
    pub fn write(&self, w: &mut Writer, cx: Cx) {
        let (run, calls) = (cx.run, &cx.caches.calls);
        let mut of = Fields::of(w, cx);
        of.file("sourceFile", self.source_file);
        of.text("sourceSymbol", self.source_symbol);
        of.number("sourceLine", self.source_line);
        of.text("callName", self.call_name);
        of.file("targetFile", self.target_file);
        of.text("targetSymbol", self.target_symbol);
        of.number("targetLine", self.target_line);
        if self.form == LinkForm::Made {
            of.confidence(self.confidence);
        }
        self.strategy.write(of.value("strategy"), run.model());
        write_literal(of.value("relation"), self.relation.literal());
        if self.form == LinkForm::General {
            of.confidence(self.confidence);
        }
        of.number("sourceColumn", self.source_column.map(Num::get));
        of.number("targetColumn", self.target_column.map(Num::get));
        of.flag("declared", self.declared);
        of.flag("chosen", self.chosen);
        of.flag("entry", self.entry);
        of.flag("jump", self.jump);
        of.text("viaType", self.via_type);
        of.file("viaTypeFile", self.via_type_file);
        of.text("viaMacro", self.via_macro);
        of.flag("ownInstance", self.own_instance);
        of.flag("navigational", self.navigational);
        of.flag("overload", self.overload);
        of.number("overloadsFit", self.overloads_fit.map(Num::get));
        of.text("decorator", self.decorator);
        of.text("twin", self.twin);
        of.number("handed", self.handed_need());
        if self.resolved_by_text {
            of.value("resolvedBy").text("text");
        }
        if let Some(types) = self.type_args {
            of.list("typeArgs", calls.type_arguments_of(types).iter(), |w, name| match name {
                Some(name) => w.text(run.texts.get(*name)),
                None => w.null(),
            });
        }
        if let Some(columns) = self.call_columns {
            of.list("callColumns", calls.columns_of(columns).iter(), |w, column| w.whole((*column).into()));
        }
        if let Some(usages) = self.via_usage {
            of.list("viaUsage", calls.usages_of(usages).iter(), |w, usage| place(w, cx, (usage.file, usage.line), &usage.through));
        }
        if let Some(others) = self.also_at {
            also_at(of.value("alsoAt"), cx, others);
        }
        of.end();
    }
}

/// A place, and those that it was reached through.
fn place(w: &mut Writer, cx: Cx, (file, line): (FileId, u32), through: &[(FileId, u32)]) {
    let mut of = Fields::of(w, cx);
    of.file("file", file);
    of.number("line", line);
    if !through.is_empty() {
        of.list("through", through, |w, at| place(w, cx, *at, &[]));
    }
    of.end();
}

/// The other calls that a link stands for.
pub fn also_at(w: &mut Writer, cx: Cx, others: AlsoAt) {
    list(w, cx.caches.calls.also_at_of(others), |w, call| {
        let mut of = Fields::of(w, cx);
        of.number("line", call.line);
        of.number("column", call.column.map(Num::get));
        of.confidence(call.confidence);
        of.end();
    });
}

/// The names of a file that are a library's types, each with the reason.
pub fn library_types(w: &mut Writer, cx: Cx, of_file: &LibraryTypes) {
    let mut of = Fields::of(w, cx);
    of.file("file", of_file.file);
    of.list("names", &of_file.names, |w, (name, reason)| two(w, |w| w.text(cx.run.texts.get(*name)), |w| write_literal(w, reason.literal())));
    of.end();
}
