//! The fields that hold a function, and the class that declares the one a call goes through.

use crate::name_set::NameSet;
use crate::tables::TypeRef;
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use link_api::Text;
use link_shared::written::is_one_word;
use model::{FileId, FunctionInfo, Id, Language, Str};
use std::borrow::Cow;

/// How many bases above the class of a receiver are asked for the field.
const MOST_BASES: usize = 3;

/// A call through a field: the function it stands in, what it is called on and the field.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct FieldCall {
    pub file: FileId,
    pub symbol: Text,
    /// `this` for the class that the function is written in.
    pub receiver: Text,
    pub member: Text,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The names under which some class declares a field that can be called. Only a call of one is asked about.
    // port: src/core/symbol-linker.ts#callableQuestions@d2c4ed1633ed
    pub(super) fn callable_fields(self) -> &'r NameSet {
        self.caches.flow.callable_fields.get_or_init(|| {
            let model = self.run.model();
            let classes = self.run.files().iter().flat_map(|file| file.classes.of(model));
            let fields = classes.flat_map(|class| class.properties.of(model));
            fields.filter(|field| field.callable(model).is_some()).map(|field| field.name.into()).collect()
        })
    }

    /// The class that declares the field of the call as one that can be called: the class of the receiver or one of its nearest
    /// bases. A method of the name or a field with data is none.
    // port: src/core/symbol-linker.ts#callableOwnerQuestion@edfb29eeab3c
    pub(super) fn callable_owner(self, call: FieldCall) -> Res<Option<TypeRef>> {
        self.caches.flow.callable_owners.get_or_try(call, || self.owner_of_field(call))
    }

    // port: src/core/symbol-linker.ts#callableOwner@fca5260a4a60
    fn owner_of_field(self, call: FieldCall) -> Res<Option<TypeRef>> {
        let (run, model) = (self.run, self.run.model());
        let receiver = run.texts.get(call.receiver);
        let written: Option<Cow<str>> = if receiver == "this" {
            match self.class_of_symbol(call.symbol) {
                Some(class) => Some(class.into()),
                None => self
                    .callable_named(call.file, call.symbol)
                    .and_then(|callable| callable.of(model).enclosing_class(model))
                    .map(|class| run.text(class).into()),
            }
        } else if is_one_word(receiver) {
            self.receiver_declared_type(call.file, call.symbol, call.receiver)?
        } else {
            None
        };
        let named = self.receiver_type_name(written.as_deref(), run.language_of(call.file), false);
        let Some(name) = named.and_then(Text::said) else { return Ok(None) };
        let mut at = self.locate_class(name, call.file, project_of(run, call.file))?.map(|file| TypeRef { name, file });
        for hop in 0..=MOST_BASES {
            let Some(class) = at else { break };
            let declared = self.class_info(class);
            let is_field =
                |class: &model::ClassInfo| class.properties.of(model).iter().any(|field| field.name == call.member && field.callable(model).is_some());
            if declared.is_some_and(is_field) {
                return Ok(Some(class));
            }
            at = if hop < MOST_BASES { self.parent_class_of(class)? } else { None };
        }
        Ok(None)
    }

    /// The class of a symbol `Class.method`.
    fn class_of_symbol(self, symbol: Text) -> Option<&'r str> {
        self.run.texts.get(symbol).split_once('.').map(|(class, _)| class).filter(|class| !class.is_empty())
    }

    /// The function that the file knows by the symbol, the first of several: a question about no call in particular.
    fn callable_named(self, file: FileId, symbol: Text) -> Option<Id<FunctionInfo>> {
        let first = self.functions_named(file, symbol).next();
        first.or_else(|| self.cut_name(symbol).and_then(|(class, name)| self.class_method_named(file, class, name)))
    }

    /// [`Cx::declared_by`] for who asks about no call in particular.
    pub(super) fn receiver_declared_type(self, file: FileId, symbol: Text, head: Text) -> Res<Option<Cow<'r, str>>> {
        let caller = self.callable_named(file, symbol).map(|callable| (callable, None));
        self.declared_by((file, symbol), caller, head, false)
    }

    /// The type that the file declares for the name in the function: of a local, a parameter or a field of its class. Of the
    /// locals of `caller` those count that the line beside it sees; without a caller the class alone is asked. `chained`: the
    /// call goes on through what the head has, and a guess at the type of a local then says nothing.
    // port: src/core/symbol-linker.ts#receiverDeclaredType@4a6d15a83d7e
    pub(crate) fn declared_by(
        self,
        (file, symbol): (FileId, Text),
        caller: Option<(Id<FunctionInfo>, Option<u32>)>,
        head: Text,
        chained: bool,
    ) -> Res<Option<Cow<'r, str>>> {
        let (run, model) = (self.run, self.run.model());
        let as_declared = |written: Str| self.named_declared_type(run.text(written), run.language_of(file));
        if let Some((caller, line)) = caller {
            if let Some(local) = self.locals_visible_at(caller, line).find(|local| local.name == head) {
                if chained && local.soft(model).is_some() {
                    return Ok(None);
                }
                return as_declared(local.type_path(model).unwrap_or(local.r#type));
            }
            let param = caller.of(model).params.of(model).iter().find(|param| param.name == head);
            if let Some((param, written)) = param.and_then(|param| Some((param, param.r#type.filter(|written| model::says(*written))?))) {
                return as_declared(param.type_path(model).unwrap_or(written));
            }
        }
        let Some(class) = self.class_of_symbol(symbol).and_then(|class| run.texts.find(class)) else { return Ok(None) };
        let class = run.analysis(file).classes.of(model).iter().find(|of| run.class_name(of) == class);
        let field = class.and_then(|class| class.properties.of(model).iter().find(|field| field.name == head));
        match field.and_then(|field| field.r#type).filter(|written| model::says(*written)) {
            Some(written) => as_declared(written),
            None => Ok(None),
        }
    }

    /// The class that a declared type names: with the path that is written before it, where one is, so that a name which is
    /// alone in the project is not taken for that of a namesake elsewhere. `None` for a type of the language.
    // port: src/core/symbol-linker.ts#namedDeclaredType@b78a4ec72a7f
    pub(crate) fn named_declared_type(self, written: &str, language: Language) -> Res<Option<Cow<'r, str>>> {
        let Some(bare) = self.receiver_type_name(Some(written), language, false) else { return Ok(None) };
        let bare = self.run.texts.get(bare);
        if bare.is_empty() {
            return Ok(Some(bare.into()));
        }
        if let Some(path) = self.written_type_path(Some(written), bare, language) {
            return Ok(Some(path.into()));
        }
        Ok(Some(dotted_path(written, bare).map_or(Cow::Borrowed(bare), |path| path.to_string().into())))
    }
}

/// The first path with dots that a written type spells for the name (`com.example.Club` in `List<com.example.Club>`).
pub(super) fn dotted_path<'w>(written: &'w str, name: &str) -> Option<&'w str> {
    if !written.contains('.') {
        return None;
    }
    let path = format!(r"(?:^|[^\w.])((?:[A-Za-z_]\w*\.)+{})(?![\w.])", js_regex::escape(name));
    js_regex::dynamic(&path, "").expect("an escaped name is a pattern").first_group(written)
}
