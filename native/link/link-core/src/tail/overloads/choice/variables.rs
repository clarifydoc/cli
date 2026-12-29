//! What the names in a call stand for: the declared types of its variables, and what they are as values.

use super::super::site::SeenLocal;
use super::super::{CallSite, Picking};
use super::bound_value::{aliased_through, settle_value, Mark, Value};
use crate::basics::names::type_head_name;
use crate::calls::Via;
use crate::rules::names::variables::{NamedLocal, VariableSite};
use crate::{Res, Told};
use js_regex::js_regex;
use link_api::{AliasedValue, Run, Text};
use model::{FileId, Id};

impl<'m> SeenLocal<'m> {
    /// The type that the local states; empty for none.
    pub(super) fn written(&self, run: &Run<'m>) -> &'m str {
        if self.called.is_some() {
            ""
        } else {
            run.text(self.local.r#type)
        }
    }

    /// What it is made from.
    pub(super) fn from(&self) -> Option<Text> {
        self.called.or(self.local.from.map(Text::from)).and_then(Text::said)
    }
}

impl<'r, 'm> Picking<'_, 'r, 'm> {
    /// Where the variables of the call are read. The locals of a site are its own, so nobody reads the line.
    pub(super) fn variable_site(&self, site: &CallSite<'m>) -> VariableSite {
        let class = site.class.map(|class| (site.file, Id::of_record(self.cx.run.model(), class)));
        VariableSite { function: site.function, line: None, class, inherited: true }
    }

    /// The locals of the name that the call sees. A call that makes one stands for its initializer.
    pub(super) fn locals_of(&self, site: &CallSite<'m>, name: &str) -> Vec<NamedLocal<'r>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let named = site.locals.iter().filter(|seen| run.text(seen.local.name) == name);
        let read = |seen: &SeenLocal<'m>| NamedLocal {
            written: seen.written(run),
            from: seen.from().map(|from| run.texts.get(from)),
            pointer: seen.local.pointer(model).is_some(),
        };
        named.map(read).collect()
    }

    /// The type that a variable of the call is declared with.
    fn declared_in(&self, site: &CallSite<'m>, name: &str, is_class: &dyn Fn(&str) -> bool) -> Res<Option<&'r str>> {
        self.cx.declared_among(name, self.variable_site(site), &self.locals_of(site, name), is_class)
    }

    /// The type that the receiver of the call is declared with, as a class and its type arguments (`ops.push(x)` on
    /// `Queue<match> ops`). None where it has none (`receiverArguments`, symbol-linker.ts:3249).
    pub(super) fn receiver_arguments(&self, site: &CallSite<'m>) -> Res<Option<(Text, Vec<Text>)>> {
        let (cx, run) = (self.cx, self.cx.run);
        let Some(head) = js_regex!(r"^(?:this(?:\.|->))?(\w+)(?:\.|->)\w+$").exec(run.text(site.call.of(run.model()).name), 0).and_then(|found| found.get(1))
        else {
            return Ok(None);
        };
        let hierarchy = cx.type_hierarchy()?;
        let Some(declared) = self.declared_in(site, head, &|name| hierarchy.ancestors(run, name).is_some())? else { return Ok(None) };
        Ok(cx.parse_generic_type(declared).filter(|(_, args)| !args.is_empty()))
    }

    /// Whether the file states the name as one of its string constants (`fileStringConstant`, symbol-linker.ts:3256).
    pub(super) fn is_file_string_constant(&self, file: FileId, name: &str) -> bool {
        let run = self.cx.run;
        run.analysis(file).string_constants(run.model()).is_some_and(|constants| constants.rows(run.model()).iter().any(|own| run.text(own.key) == name))
    }

    /// What the type at the head of a declaration holds where it is an alias, through the aliases that it names in turn
    /// (`aliasedAs`, symbol-linker.ts:3638). Nothing where one of them does not say.
    pub(super) fn aliased_as(&self, head: &str, site: &CallSite<'m>) -> Res<Told<AliasedValue>> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        if head.is_empty() || !cx.is_name_of_alias(head) {
            return Ok(Told::Unsaid);
        }
        let mut via = Via { steps: Some(Vec::new()), ..Via::default() };
        let head = texts.keep(head);
        cx.dealias(head, site.file, Some(&mut via))?;
        let steps = via.steps.unwrap_or_default();
        if steps.is_empty() {
            // The name of a class too, and no alias of it is nearer: it means the class.
            return Ok(if cx.tables.class_files.of(head).is_empty() { Told::Nothing } else { Told::Unsaid });
        }
        let read = self.hooks_of(site.file).map_or(Ok(None), |calls| calls.aliased_value())?;
        let held: Vec<Option<AliasedValue>> = steps.iter().map(|step| read.and_then(|read| read(texts.get(*step)))).collect();
        Ok(Told::or_nothing(aliased_through(&held)))
    }

    /// What a name of the call stands for as a value: the mark of the language, settled by what only the project says. That is
    /// the declaration of a field that another file declares, and the alias that a variable is declared with, which may hold a
    /// value only read, a reference or a pointer. `as_object`: the value that a member is called on, reached through a pointer
    /// or not (`settledValue`, symbol-linker.ts:3652).
    pub(super) fn settled_value(&self, mark: Option<Mark>, name: Option<Text>, site: &CallSite<'m>, as_object: bool) -> Res<Option<Value>> {
        let (cx, run) = (self.cx, self.cx.run);
        let (mark, name) = match (mark, name) {
            (Some(mark), Some(name)) => (mark, name),
            (Some(Mark::Value(value)), None) => return Ok(Some(value)),
            _ => return Ok(None),
        };
        let class = self.variable_site(site).class;
        let field = |asked: bool| class.filter(|_| asked).map_or(Ok(None), |class| cx.declared_field(class, name));
        let elsewhere = matches!(mark, Mark::Elsewhere { .. });
        let stated = field(elsewhere)?;
        let declared = match stated {
            Some(field) => field.r#type.map(|written| run.text(written)),
            None if elsewhere => return Ok(None),
            None => {
                self.declared_in(site, run.texts.get(name), &|class| run.texts.find(class).is_some_and(|class| !cx.tables.class_files.of(class).is_empty()))?
            }
        };
        let alias = declared.filter(|declared| !declared.is_empty()).map_or(Ok(Told::Unsaid), |declared| self.aliased_as(type_head_name(declared), site))?;
        let given = field(mark == Mark::Value(Value::Temporary) && !self.is_own_name(site, name))?;
        Ok(settle_value(run.model(), mark, stated.or(given), alias, as_object))
    }

    /// Whether a class of the project declares a method of the name, one of an instance that is built in place aside
    /// (`projectDeclaresMethod`, symbol-linker.ts:5511).
    // port: src/core/symbol-linker.ts#projectDeclaresMethod@27b74c4e5589
    pub(super) fn project_declares_method(&self, name: Text) -> bool {
        let model = self.cx.run.model();
        let names = || {
            let classes = self.cx.run.files().iter().flat_map(|file| file.classes.of(model));
            let methods = classes.flat_map(|class| class.methods.of(model));
            methods.filter(|method| method.local_to(model).is_none()).map(|method| Text::from(method.name)).collect()
        };
        self.choice.declared_methods.get_or_init(names).contains(name)
    }
}
