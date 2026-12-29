//! A link and a need as JSON, their keys in the order of the literals that make them in the TypeScript.

use link_api::Text;
use link_core::{AlsoAt, Cx, HandedNeed, Hit, Link, LinkForm, NeedSite};
use model::{write_literal, FileId, Kind, Num, Value, Writer};

/// An object that is being written.
struct Fields<'w, 'r, 'm> {
    w: &'w mut Writer,
    cx: Cx<'r, 'm>,
}

impl<'w, 'r, 'm> Fields<'w, 'r, 'm> {
    fn of(w: &'w mut Writer, cx: Cx<'r, 'm>) -> Self {
        w.open(Kind::Object);
        Fields { w, cx }
    }

    fn end(self) {
        self.w.close(Kind::Object);
    }

    fn text(&mut self, key: &str, text: Text) {
        self.w.key(key);
        self.w.text(self.cx.run.texts.get(text));
    }

    fn file(&mut self, key: &str, file: FileId) {
        self.w.key(key);
        self.w.text(self.cx.run.path(file));
    }

    fn number(&mut self, key: &str, number: u32) {
        self.w.key(key);
        self.w.whole(number.into());
    }

    fn some_number(&mut self, key: &str, number: Option<Num>) {
        if let Some(number) = number {
            self.number(key, number.get());
        }
    }

    fn some_text(&mut self, key: &str, text: Option<Text>) {
        if let Some(text) = text {
            self.text(key, text);
        }
    }

    /// A flag is `true` or not there.
    fn flag(&mut self, key: &str, is: bool) {
        if is {
            self.w.key(key);
            self.w.boolean(true);
        }
    }

    fn list<T>(&mut self, key: &str, of: impl IntoIterator<Item = T>, item: impl FnMut(&mut Writer, T)) {
        self.w.key(key);
        list(self.w, of, item);
    }

    fn place(w: &'w mut Writer, cx: Cx<'r, 'm>, file: FileId, line: u32) -> Self {
        let mut place = Fields::of(w, cx);
        place.file("file", file);
        place.number("line", line);
        place
    }
}

pub(crate) fn list<T>(w: &mut Writer, of: impl IntoIterator<Item = T>, mut item: impl FnMut(&mut Writer, T)) {
    w.open(Kind::List);
    for one in of {
        w.item();
        item(w, one);
    }
    w.close(Kind::List);
}

pub(crate) fn link(w: &mut Writer, cx: Cx, link: &Link) {
    let calls = &cx.caches.calls;
    let mut of = Fields::of(w, cx);
    of.file("sourceFile", link.source_file);
    of.text("sourceSymbol", link.source_symbol);
    of.number("sourceLine", link.source_line);
    of.text("callName", link.call_name);
    of.file("targetFile", link.target_file);
    of.text("targetSymbol", link.target_symbol);
    of.number("targetLine", link.target_line);
    let confidence = |of: &mut Fields| {
        if let Some(confidence) = link.confidence {
            of.w.key("confidence");
            write_literal(of.w, confidence.literal());
        }
    };
    if link.form == LinkForm::Made {
        confidence(&mut of);
    }
    of.w.key("strategy");
    link.strategy.write(of.w, cx.run.model());
    of.w.key("relation");
    write_literal(of.w, link.relation.literal());
    if link.form == LinkForm::General {
        confidence(&mut of);
    }
    of.some_number("sourceColumn", link.source_column);
    of.some_number("targetColumn", link.target_column);
    of.flag("declared", link.declared);
    of.flag("chosen", link.chosen);
    of.flag("entry", link.entry);
    of.flag("jump", link.jump);
    of.some_text("viaType", link.via_type);
    if let Some(file) = link.via_type_file {
        of.file("viaTypeFile", file);
    }
    of.some_text("viaMacro", link.via_macro);
    of.flag("ownInstance", link.own_instance);
    of.flag("navigational", link.navigational);
    of.flag("overload", link.overload);
    of.some_number("overloadsFit", link.overloads_fit);
    of.some_text("decorator", link.decorator);
    of.some_text("twin", link.twin);
    of.some_number("handed", link.handed);
    if link.resolved_by_text {
        of.w.key("resolvedBy");
        of.w.text("text");
    }
    if let Some(types) = link.type_args {
        of.list("typeArgs", calls.type_arguments_of(types).iter(), |w, name| match name {
            Some(name) => w.text(cx.run.texts.get(*name)),
            None => w.null(),
        });
    }
    if let Some(columns) = link.call_columns {
        of.list("callColumns", calls.columns_of(columns).iter(), |w, column| w.whole((*column).into()));
    }
    if let Some(usages) = link.via_usage {
        of.list("viaUsage", calls.usages_of(usages).iter(), |w, usage| {
            let mut of = Fields::place(w, cx, usage.file, usage.line);
            if !usage.through.is_empty() {
                of.list("through", &usage.through, |w, (file, line)| Fields::place(w, cx, *file, *line).end());
            }
            of.end();
        });
    }
    if let Some(others) = link.also_at {
        of.w.key("alsoAt");
        also_at(of.w, cx, others);
    }
    of.end();
}

/// The other calls that a link stands for.
pub(crate) fn also_at(w: &mut Writer, cx: Cx, others: AlsoAt) {
    list(w, cx.caches.calls.also_at_of(others), |w, call| {
        let mut of = Fields::of(w, cx);
        of.number("line", call.line);
        of.some_number("column", call.column);
        if let Some(confidence) = call.confidence {
            of.w.key("confidence");
            write_literal(of.w, confidence.literal());
        }
        of.end();
    });
}

pub(crate) fn need(w: &mut Writer, cx: Cx, need: &HandedNeed) {
    let mut of = Fields::of(w, cx);
    of.number("id", need.id);
    of.number("inSolve", need.in_solve);
    of.w.key("owner");
    let Hit { file, symbol, line } = need.owner;
    let mut owner = Fields::of(of.w, cx);
    owner.file("file", file);
    owner.text("symbol", symbol);
    owner.number("line", line);
    owner.end();
    of.w.key("sites");
    let sites = Fields::of(of.w, cx);
    for (at, hands) in &need.sites {
        sites.w.key(&format!("{}\0{}\0{}", cx.run.path(at.file), at.line, cx.run.texts.get(at.call)));
        match hands {
            NeedSite::Hands => sites.w.text("hands"),
            NeedSite::Other => sites.w.text("other"),
            NeedSite::Need(of) => sites.w.whole((*of).into()),
        }
    }
    sites.end();
    of.flag("unknown", need.unknown);
    of.end();
}

/// What an attribute assignment writes, one that no method serves.
pub(crate) fn attribute_write(w: &mut Writer, cx: Cx, write: &link_core::AttributeWrite) {
    let mut of = Fields::of(w, cx);
    of.text("function", write.function);
    of.file("file", write.file);
    of.number("line", write.line);
    of.text("member", write.member);
    of.text("typeName", write.type_name);
    of.file("typeFile", write.type_file);
    of.end();
}

pub(crate) fn library_types(w: &mut Writer, cx: Cx, of_file: &link_core::LibraryTypes) {
    let mut of = Fields::of(w, cx);
    of.file("file", of_file.file);
    of.list("names", &of_file.names, |w, (name, reason)| {
        w.open(Kind::List);
        w.item();
        w.text(cx.run.texts.get(*name));
        w.item();
        write_literal(w, reason.literal());
        w.close(Kind::List);
    });
    of.end();
}

pub(crate) fn patch(w: &mut Writer, cx: Cx, patch: &link_api::Patch) {
    let mut of = Fields::of(w, cx);
    match patch {
        link_api::Patch::Import { file, import, specifiers } => {
            of.file("file", *file);
            of.number("import", *import);
            of.list("specifiers", specifiers, |w, name| w.text(cx.run.texts.get(*name)));
        }
        link_api::Patch::Class { file, class, name, namespace } => {
            of.file("file", *file);
            of.number("class", *class);
            of.text("name", *name);
            of.text("namespace", *namespace);
        }
    }
    of.end();
}
