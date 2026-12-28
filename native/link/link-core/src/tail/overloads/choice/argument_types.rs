//! The types of what a call passes: of its variables, its chains, and of what a function around the call is handed.
//!
//! The other readings end where the project ends. Here a type is followed hop by hop as it is declared, so it may be one of a
//! library, whose members the plugin of the language states.

use super::super::site::SeenLocal;
use super::super::{CallSite, Picking};
use crate::basics::limits::MAX_RECEIVER_CHAIN;
use crate::basics::names::{awaited_type, type_arguments_of, type_head_name};
use crate::calls::guards;
use crate::calls::{CallAt, Chain, DeclaredType, Initializer, Place, Receiver, Segment, Written};
use crate::classes::plain_symbol;
use crate::contracts::class_type_parameters;
use crate::rules::chains::walk::ELEMENT_STEP;
use crate::rules::declared::library_types::is_dynamic_type;
use crate::visible::packages::project_of;
use crate::{class_key, Cx, Link, MemberSide, Point, Res, TypeRef};
use js_regex::js_regex;
use link_api::Text;
use model::{said, trim, CallInfoArgFrom, CallInfoHanded, FileId, FunctionInfoLocalTypes, Language, List, Num, Str};

/// How many locals and steps the type of an argument is followed through.
const MAX_ARGUMENT_HOPS: u32 = 12;

/// Reads what the call passes, in the scope of the source of the link.
pub(super) struct Argument<'s, 'p, 'r, 'm> {
    pub picking: &'s Picking<'p, 'r, 'm>,
    /// A copy, whose source the body of a route changes ([`CallSite::typing`]).
    pub link: Link,
    pub site: &'s CallSite<'m>,
}

/// What a function that is handed something states of it: a reference (`handed`) or a name that a closure around the call binds
/// (`argFrom`).
#[derive(Clone, Copy)]
pub(super) struct Given<'m> {
    written: Option<Text>,
    from: Option<Text>,
    element: bool,
    awaited: bool,
    arg_types: Option<&'m [Option<Str>]>,
}

/// What a local holds of the declared result of a call.
struct Held<'r> {
    written: Option<&'r str>,
    /// The awaited result stays a generic type that the async types of the language do not open.
    wrapped: bool,
}

/// Whether a type argument names no type: `_`, `_ <: Club`, `? extends Club`.
fn is_wildcard(written: &str) -> bool {
    js_regex!(r"^[_?](?!\w)").test(written)
}

fn starts_capital(name: &str) -> bool {
    name.starts_with(|first: char| first.is_ascii_uppercase())
}

/// Whether the function, whose type parameters these are, leaves its result open.
fn is_own_parameter(cx: Cx, declared: &DeclaredType) -> bool {
    let head = type_head_name(cx.run.texts.get(declared.written));
    declared.type_parameters.as_ref().is_some_and(|names| names.iter().any(|name| cx.run.texts.get(*name) == head))
}

/// The class of the project that a point is at.
fn class_of(point: Option<Point>) -> Option<TypeRef> {
    point?.class().filter(|class| class.name != Text::EMPTY)
}

impl<'m> Given<'m> {
    pub(super) fn of_reference(cx: Cx<'_, 'm>, handed: &'m CallInfoHanded) -> Self {
        Self::of(cx, (handed.r#type, handed.from), handed.element.is_some(), handed.awaited.is_some(), handed.arg_types)
    }

    fn of_binding(cx: Cx<'_, 'm>, from: &'m CallInfoArgFrom) -> Self {
        Self::of(cx, (from.r#type, from.from), from.element.is_some(), false, from.arg_types)
    }

    fn of(cx: Cx<'_, 'm>, (written, from): (Option<Str>, Option<Str>), element: bool, awaited: bool, arg_types: Option<List<Option<Str>>>) -> Self {
        let said = |text| said(text).map(Text::from);
        Given { written: said(written), from: said(from), element, awaited, arg_types: arg_types.map(|types| types.of(cx.run.model())) }
    }
}

impl<'r, 'm> Argument<'_, '_, 'r, 'm> {
    fn cx(&self) -> Cx<'r, 'm> {
        self.picking.cx
    }

    fn text(&self, text: Text) -> &'r str {
        self.cx().run.texts.get(text)
    }

    fn file(&self) -> FileId {
        self.link.source_file
    }

    fn language(&self) -> Language {
        self.cx().run.language_of(self.file())
    }

    pub(super) fn place(&self) -> Place {
        let consumer = self.site.class.map_or(Text::EMPTY, |class| self.cx().run.class_name(class));
        Place { file: self.file(), symbol: self.link.source_symbol, consumer }
    }

    fn binds(&self, name: Text) -> bool {
        self.site.route_names.as_ref().is_some_and(|names| names.contains(name))
    }

    /// While the guard lives, the parameters and the locals of the caller are those of the overload that holds the call
    /// (`add(Builder b)` beside `add(Spec s)`) (`atCallSite`, symbol-linker.ts:5338).
    // port: src/core/symbol-linker.ts#atCallSite@f74779bb13bd
    pub(super) fn at_call_site(&self) -> guards::Kept<'r, Option<CallAt>> {
        let call = self.site.call.of(self.cx().run.model());
        let at = CallAt { file: self.file(), symbol: self.link.source_symbol, line: call.line, column: call.column.map(Num::get) };
        guards::set(&self.cx().caches.calls.call_at, Some(at))
    }

    /// The chain that the text is, read as what a member is called on.
    fn chain(&self, written: &str) -> Option<Chain> {
        self.cx().receiver_chain_of(&[written, ".x"].concat(), Some(self.language()))
    }

    /// An argument that is written as a member or a call (`.c.id`, `.club.name()`), typed the way a receiver is: by the declared
    /// type of the field or the declared result of the method that its last step names, in the scope of the caller, else step by
    /// step. `?` where nothing declares it. A chain whose first name the route itself binds is read step by step alone, for the
    /// list of the callable may type that of another case (`memberKind`, symbol-linker.ts:5355).
    // port: src/core/symbol-linker.ts#memberKind@ae1103ad7755
    pub(super) fn member_kind(&self, chain: &str, key_of: &dyn Fn(Text) -> Res<Text>) -> Res<Option<Text>> {
        let head = chain.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').next().unwrap_or("");
        let own = self.site.route_names.as_ref().is_some_and(|names| names.has_text(&self.cx().run.texts, head));
        self.argument_chain_kind(chain, key_of, !own)
    }

    /// (`memberKindAt`, symbol-linker.ts:5362)
    // port: src/core/symbol-linker.ts#memberKindAt@8cfb90ca016e
    fn member_kind_at(&self, chain: &[Segment], key_of: &dyn Fn(Text) -> Res<Text>) -> Res<Option<Text>> {
        let cx = self.cx();
        let declared = match cx.chain_declared_type(self.place(), chain, 0)? {
            Some(declared) => Some(declared),
            None => self.class_call_declared_type(chain)?,
        };
        // What is written as a type parameter of the method (`def fetch[A](id: String): A`) the call binds, and one of its class
        // or its file (`T get()` of `Box<T>`) the type argument of the receiver: no kind either way.
        if let Some(declared) = declared {
            let is_open = is_own_parameter(cx, &declared) || cx.is_declared_type_parameter(declared.file, self.text(declared.written));
            return if is_open { Ok(None) } else { key_of(declared.written).map(Some) };
        }
        // A type that the walk over the declared types does not reach (the class of the step shares its name with a companion) may
        // still be a class of the project that the chain leads to.
        class_of(cx.chain_point(self.place(), chain, 0, false, None, None)?).map(|class| key_of(class.name)).transpose()
    }

    /// The key of an argument that the other readings leave unknown, a variable or a chain: typed step by step as declared. It
    /// may end in a type of a library (`ConnectionIO[Club]`), pass a member of a library whose result the plugin states, read a
    /// getter without parameters, and bind the type parameter of a class by what the receiver is declared with
    /// (`Attached[Update].value`, declared as `R`, is an `Update`). None where a step says nothing, and for a placeholder.
    /// `members`: the reading of [`Argument::member_kind_at`] is asked before, for the same chain at the same call
    /// (`argumentChainKind`, symbol-linker.ts:5391).
    // port: src/core/symbol-linker.ts#argumentChainKind@2bd381ea665d
    pub(super) fn argument_chain_kind(&self, written: &str, key_of: &dyn Fn(Text) -> Res<Text>, members: bool) -> Res<Option<Text>> {
        let Some(chain) = self.chain(written) else { return Ok(None) };
        let _call = self.at_call_site();
        if members && chain.len() <= MAX_RECEIVER_CHAIN + 1 {
            let known = self.member_kind_at(&chain, key_of)?.filter(|kind| self.text(*kind) != "?");
            if known.is_some() {
                return Ok(known);
            }
        }
        let declared = self.argument_type(&chain, 0)?.filter(|declared| !is_dynamic_type(self.text(declared.text)));
        declared.map(|declared| key_of(declared.text)).transpose()
    }

    /// The declared type of a chain as written, with the file of it, and never a type parameter. A call that nothing declares a
    /// result of has the one that the plugin states of a member that every value has (`argumentType`, symbol-linker.ts:5410).
    // port: src/core/symbol-linker.ts#argumentType@3418b99bd849
    fn argument_type(&self, chain: &[Segment], depth: u32) -> Res<Option<Written>> {
        let declared = self.declared_argument_type(chain, depth)?;
        let Some(last) = chain.last().filter(|last| declared.is_none() && last.call && !last.ctor && self.text(last.name) != ELEMENT_STEP) else {
            return Ok(declared);
        };
        self.library_member("", last.name, None, self.file())
    }

    /// What the plugin says a member of a library type gives, in the language of the call.
    fn library_member(&self, owner: &str, member: Text, handed: Option<&str>, file: FileId) -> Res<Option<Written>> {
        let hook = self.picking.hooks_of(self.file()).map_or(Ok(None), |calls| calls.library_member_result())?;
        let given = hook.and_then(|result| result(owner, self.text(member), handed)).filter(|given| !given.is_empty());
        Ok(given.map(|given| Written { text: self.cx().run.texts.keep(&given), file }))
    }

    /// (`declaredArgumentType`, symbol-linker.ts:5418)
    // port: src/core/symbol-linker.ts#declaredArgumentType@421a29651e9d
    fn declared_argument_type(&self, chain: &[Segment], depth: u32) -> Res<Option<Written>> {
        let cx = self.cx();
        let [head, ..] = chain else { return Ok(None) };
        if depth > MAX_ARGUMENT_HOPS || chain.iter().any(|step| step.ctor || step.index) {
            return Ok(None);
        }
        let last = &chain[chain.len() - 1];
        if chain.len() == 1 && !last.call {
            return self.variable_type(last.name, depth);
        }
        // A name that the route binds is that of another case in the list of the callable, which the shared readings go by.
        let known = if !head.call && self.binds(head.name) {
            None
        } else {
            match cx.chain_declared_type(self.place(), chain, 0)? {
                Some(known) => Some(known),
                None => self.class_call_declared_type(chain)?,
            }
        };
        if let Some(known) = known {
            if is_own_parameter(cx, &known) {
                return Ok(None);
            }
            if !cx.is_declared_type_parameter(known.file, self.text(known.written)) {
                return Ok(Some(Written { text: known.written, file: known.file }));
            }
        }
        if chain.len() == 1 {
            return Ok(None);
        }
        let owner = self.argument_type(&chain[..chain.len() - 1], depth + 1)?;
        let name = self.text(head.name);
        if owner.is_none() && chain.len() == 2 && last.call && !head.call && starts_capital(name) && cx.tables.class_files.of(head.name).is_empty() {
            let hook = self.picking.hooks_of(self.file()).map_or(Ok(None), |calls| calls.library_static_result())?;
            if let Some(given) = hook.and_then(|result| result(name, self.text(last.name))).filter(|given| !given.is_empty()) {
                return Ok(Some(Written { text: cx.run.texts.keep(given), file: self.file() }));
            }
        }
        // What a closure that is handed to the member gives, where the plugin states it (`ids.traverse(=>RClub.remove())`).
        let body = last.args.filter(|_| last.call).and_then(|args| self.text(args).strip_prefix("=>"));
        let lambda = body.and_then(|body| self.chain(body));
        let is_project = |owner: Option<Written>| match owner {
            Some(owner) => Res::Ok(self.project_point(owner)?.is_some()),
            None => Ok(self.picking.project_declares_method(last.name)),
        };
        if let Some(lambda) = lambda {
            if !is_project(owner)? {
                let Some(handed) = self.argument_type(&lambda, depth + 1)? else { return Ok(None) };
                let of = owner.map_or("", |owner| self.text(owner.text));
                return self.library_member(of, last.name, Some(self.text(handed.text)), handed.file);
            }
        }
        owner.map_or(Ok(None), |owner| self.member_declared_type(owner, last))
    }

    /// The type of an argument that a closure or a pattern around the call binds. An operator that hands on two arguments has a
    /// type for each; one entry is the type of the one that it hands on (`lambdaArgumentType`, symbol-linker.ts:5444).
    // port: src/core/symbol-linker.ts#lambdaArgumentType@143fa3a0c324
    pub(super) fn lambda_argument_type(&self, from: &'m CallInfoArgFrom) -> Res<Option<Written>> {
        let types = self.handed_types(Given::of_binding(self.cx(), from))?.unwrap_or_default();
        Ok(match from.nth {
            None if types.len() == 1 => types[0],
            Some(nth) if types.len() > 1 => types.get(nth.get() as usize).copied().flatten(),
            _ => None,
        })
    }

    /// The type as something that is handed on. None for one that says nothing.
    fn told(&self, written: &str, file: FileId) -> Option<Written> {
        let says = !written.is_empty() && !is_dynamic_type(written) && !is_wildcard(trim(written));
        (says && !self.cx().is_declared_type_parameter(file, written)).then(|| Written { text: self.cx().run.texts.keep(written), file })
    }

    /// What a reference or a closure is handed: the type that the plugin states, else what the chain declares that it is handed
    /// by, or what the operators of that type hand on. One entry stands for every argument, several are one each, None for one
    /// that nothing says (`handedTypes`, symbol-linker.ts:5455).
    // port: src/core/symbol-linker.ts#handedTypes@b7062afc810e
    pub(super) fn handed_types(&self, handed: Given<'m>) -> Res<Option<Vec<Option<Written>>>> {
        let cx = self.cx();
        let one = |told: Option<Written>| Ok(told.map(|told| vec![Some(told)]));
        let from = match (handed.written, handed.from) {
            (Some(written), Some(from)) => {
                let head = Written { text: written, file: self.file() };
                let headed = self.headed_types(head, self.text(from), handed.element)?;
                return Ok(headed.map(|types| types.iter().map(|of| self.told(self.text(of.text), of.file)).collect()));
            }
            (Some(written), None) => return one(self.told(self.text(written), self.file())),
            (None, Some(from)) => from,
            (None, None) => return Ok(None),
        };
        let _call = self.at_call_site();
        let chain = if handed.arg_types.is_some() || handed.awaited { None } else { self.chain(self.text(from)) };
        let declared = chain.map_or(Ok(None), |chain| self.argument_type(&chain, 0))?;
        if let Some(declared) = declared {
            if !handed.element {
                return one(self.told(self.text(declared.text), declared.file));
            }
            if let Some(args) = self.handed_arguments(declared)? {
                return Ok(match &args[..] {
                    [_, _, ..] => Some(args.iter().map(|of| self.told(self.text(of.text), of.file)).collect()),
                    _ => args.first().and_then(|of| self.told(self.text(of.text), of.file)).map(|told| vec![Some(told)]),
                });
            }
        }
        let arg_types = handed.arg_types.map(|types| types.iter().map(|of| of.map(Text::from)).collect::<Box<[Option<Text>]>>());
        let point = match &arg_types {
            Some(types) => cx.generic_head_chain_point(self.place(), from, types, handed.element)?,
            None => None,
        };
        let point = match point {
            Some(point) => Some(point),
            None => {
                let local = Initializer { from: Some(from), element: handed.element, awaited: handed.awaited, arg_types, ..Initializer::default() };
                cx.initializer_point(self.place(), &local, 0)?
            }
        };
        one(class_of(point).and_then(|class| self.told(self.text(class.name), class.file)))
    }

    /// What the operators of a type hand on, in the language of the call.
    fn handed_arguments(&self, of: Written) -> Res<Option<Vec<Written>>> {
        let hook = self.picking.hooks_of(self.file()).map_or(Ok(None), |calls| calls.handed_arguments())?;
        let args = hook.and_then(|handed| handed(self.text(of.text)));
        Ok(args.map(|args| args.iter().map(|arg| Written { text: self.cx().run.texts.keep(arg), file: of.file }).collect()))
    }

    /// What a chain declares whose first name is a value of the type (`club.cars()` in a closure that is handed a `Club`), with
    /// `element` what the operators of that type hand on. None where a step is not declared (`headedTypes`,
    /// symbol-linker.ts:5489).
    // port: src/core/symbol-linker.ts#headedTypes@1bfb7d92772e
    fn headed_types(&self, head: Written, from: &str, element: bool) -> Res<Option<Vec<Written>>> {
        let cx = self.cx();
        let Some(chain) = self.chain(from).filter(|chain| chain.len() <= MAX_RECEIVER_CHAIN + 1) else { return Ok(None) };
        let element_in = |of: Written| cx.declared_element_in(cx.run.language_of(of.file), of.text, of.file, None);
        let rest = &chain[1..];
        let mut at = Some(head);
        for step in rest {
            let Some(now) = at else { break };
            at = match cx.is_element_step(step) {
                true if step.args.is_some_and(|args| !trim(self.text(args)).is_empty()) => None,
                true => element_in(now)?,
                false => self.member_declared_type(now, step)?,
            };
        }
        if let Some(at) = at {
            if !element {
                return Ok(Some(vec![at]));
            }
            if let Some(args) = self.handed_arguments(at)? {
                return Ok(Some(args));
            }
            if let Some(held) = element_in(at)? {
                return Ok(Some(vec![held]));
            }
        }
        let start = cx.returned_point(Some(head.text), head.file, Receiver::none(Text::EMPTY), false, None)?;
        let taken = element.then(|| Segment { call: true, ..Segment::named(cx.run.texts.keep(ELEMENT_STEP)) });
        let steps: Vec<Segment> = rest.iter().cloned().chain(taken).collect();
        let point = cx.walk_chain(start, &steps, false, None, Some(self.language()))?;
        Ok(class_of(point).map(|class| vec![Written { text: class.name, file: class.file }]))
    }

    /// The class of the project that a value of the declared type is of. None for a type of a library (`projectPoint`,
    /// symbol-linker.ts:5517).
    // port: src/core/symbol-linker.ts#projectPoint@c7d69099837a
    fn project_point(&self, owner: Written) -> Res<Option<TypeRef>> {
        let cx = self.cx();
        let head = type_head_name(self.text(owner.text));
        if !cx.run.texts.find(head).is_some_and(|head| !cx.tables.class_files.of(head).is_empty()) {
            return Ok(None);
        }
        let point = cx.returned_point(Some(owner.text), owner.file, Receiver::none(Text::EMPTY), false, None)?;
        Ok(point.and_then(|point| point.class()).filter(|class| plain_symbol(self.text(class.name)) == head))
    }

    /// The declared type of a parameter, of a local or of a field of the class. A local that states a call has the type that this
    /// one declares (`variableType`, symbol-linker.ts:5524).
    // port: src/core/symbol-linker.ts#variableType@91bd7d223360
    fn variable_type(&self, name: Text, depth: u32) -> Res<Option<Written>> {
        let (cx, run, model) = (self.cx(), self.cx().run, self.cx().run.model());
        let stated = |written: Option<&str>| {
            let written = written.filter(|written| !written.is_empty() && !cx.is_declared_type_parameter(self.file(), written));
            written.map(|written| Written { text: run.texts.keep(written), file: self.file() })
        };
        let mut params = self.site.function.of(model).params.of(model).iter();
        if let Some(param) = params.find(|param| Text::from(param.name) == name && param.is_receiver(model) != Some(true)) {
            return Ok(stated(param.r#type.map(|written| run.text(written))));
        }
        let mut locals = self.locals(name);
        let Some(first) = locals.next() else {
            let is_class = |class: &str| run.texts.find(class).is_some_and(|class| !cx.tables.class_files.of(class).is_empty());
            let site = self.picking.variable_site(self.site);
            let site = crate::rules::names::variables::VariableSite { class: site.class.map(|(_, class)| (self.file(), class)), ..site };
            return Ok(stated(cx.declared_among(self.text(name), site, &[], &is_class)?));
        };
        let reads = |seen: &SeenLocal<'m>| (seen.written(run), seen.from(), seen.local.awaited == Some(true));
        if locals.any(|local| reads(local) != reads(first)) {
            return Ok(None);
        }
        let (written, from, awaited) = reads(first);
        if !written.is_empty() {
            return Ok(stated(Some(written)));
        }
        let Some(from) = from.filter(|_| gives_whole(first.local, first.called.is_some(), model)) else { return Ok(None) };
        let chain = self.chain(self.text(from));
        let Some(declared) = chain.map_or(Ok(None), |chain| self.argument_type(&chain, depth + 1))? else { return Ok(None) };
        if !awaited {
            return Ok(Some(declared));
        }
        let held = self.awaited_held(declared, true).written;
        let held = held.filter(|held| !held.is_empty() && !is_wildcard(held) && !cx.is_declared_type_parameter(declared.file, held));
        Ok(held.map(|held| Written { text: run.texts.keep(held), file: declared.file }))
    }

    /// The locals of the name that the call sees.
    fn locals(&self, name: Text) -> impl Iterator<Item = &SeenLocal<'m>> {
        self.site.locals.iter().filter(move |seen| Text::from(seen.local.name) == name)
    }

    /// What a member of a value of the declared type is declared to be: that of the field, the getter or the method of a class of
    /// the project, else what the plugin states of the library type (`memberDeclaredType`, symbol-linker.ts:5543).
    // port: src/core/symbol-linker.ts#memberDeclaredType@5c8279c27e4f
    fn member_declared_type(&self, owner: Written, member: &Segment) -> Res<Option<Written>> {
        let (cx, run, model) = (self.cx(), self.cx().run, self.cx().run.model());
        let written = self.text(owner.text);
        if js_regex!(r"\[\]\??$|\.\.\.$").test(trim(written)) {
            return Ok(None);
        }
        let library = || {
            let hook = self.picking.hooks_of(owner.file).map_or(Ok(None), |calls| calls.library_member_result())?;
            let given = hook.and_then(|result| result(written, self.text(member.name), None)).filter(|given| !given.is_empty());
            // The element of a `List<T>` is what `T` stands for, which its name does not say.
            let given = given.filter(|given| !cx.is_declared_type_parameter(owner.file, given));
            Res::Ok(given.map(|given| Written { text: run.texts.keep(&given), file: owner.file }))
        };
        let Some(class) = self.project_point(owner)? else { return library() };
        let declared = if member.call {
            self.argument_method_return(class, member.name)?
        } else {
            match cx.field_declared_type((class.name, Some(class.file)), member.name, true)? {
                Some(field) => Some(DeclaredType { written: field.text, file: field.file, type_parameters: None, by: None }),
                None => self.getter_declared_return(class, member.name)?,
            }
        };
        // A type of a library that the project only extends keeps the members that the library gives it.
        let Some(declared) = declared else { return if cx.library_type_only_extended(class) { library() } else { Ok(None) } };
        if is_own_parameter(cx, &declared) {
            return Ok(None);
        }
        let result = self.text(declared.written);
        if !cx.is_declared_type_parameter(declared.file, result) {
            return Ok(Some(Written { text: declared.written, file: declared.file }));
        }
        // A type parameter of the class itself is what the type argument of the receiver at its place says. One of a base is not
        // bound here.
        let name = self.text(class.name);
        let plain = plain_symbol(name);
        let mut classes = run.analysis(class.file).classes.of(model).iter();
        let declaring = classes.find(|own| {
            let named = self.text(run.class_name(own)) == plain && (plain == name || class_key(run, own) == class.name);
            let has_field = || own.properties.of(model).iter().any(|field| Text::from(field.name) == member.name);
            named && (has_field() || own.methods.of(model).iter().any(|method| Text::from(method.name) == member.name))
        });
        let parameter = |own| class_type_parameters(run, own).of(model).iter().position(|parameter| run.text(*parameter) == trim(result));
        let bound = declaring.and_then(parameter).and_then(|at| type_arguments_of(written).get(at).copied());
        let bound = bound.filter(|bound| js_regex!(r"^[A-Za-z_][\w.:]*\s*(?:$|[<[])").test(*bound) && !is_wildcard(bound));
        let bound = bound.filter(|bound| !cx.is_declared_type_parameter(owner.file, bound));
        Ok(bound.map(|bound| Written { text: run.texts.keep(bound), file: owner.file }))
    }

    /// What a getter without parameters of the class declares, read without a call (`getterDeclaredReturn`,
    /// symbol-linker.ts:5566).
    // port: src/core/symbol-linker.ts#getterDeclaredReturn@e9607f549314
    fn getter_declared_return(&self, class: TypeRef, name: Text) -> Res<Option<DeclaredType>> {
        if self.cx().runs_getter(class, name)? {
            self.cx().method_declared_return(class, name)
        } else {
            Ok(None)
        }
    }

    /// A call on a class of the project itself (`Fixtures.find(id)`): the result that its method declares, one of a library too
    /// (`Query[Club]`), which the walk from a receiver leaves out. Only where the scope names no value so. A member without
    /// parentheses is one only where it runs a getter (`classCallDeclaredType`, symbol-linker.ts:5584).
    // port: src/core/symbol-linker.ts#classCallDeclaredType@b3be8f925289
    fn class_call_declared_type(&self, chain: &[Segment]) -> Res<Option<DeclaredType>> {
        let cx = self.cx();
        let [head, last] = chain else { return Ok(None) };
        if head.call || head.ctor || !starts_capital(self.text(head.name)) {
            return Ok(None);
        }
        let project = project_of(cx.run, self.file());
        let (name, file) = match cx.imported_type_ref(head.name, self.file(), project)? {
            Some(imported) => imported,
            None => (head.name, cx.type_file_for(head.name, self.file(), project, head.name)?),
        };
        let Some(file) = file else { return Ok(None) };
        let class = TypeRef { name, file };
        if last.call {
            self.argument_method_return(class, last.name)
        } else {
            self.getter_declared_return(class, last.name)
        }
    }

    /// A variable that no declaration types, by the call that it is made from (`res <- league.update(club)`): the class of the
    /// project that the declared result of that call names, as a key. None where the initializers do not agree on one and where
    /// the result is no class of the project (`initializedKind`, symbol-linker.ts:5656).
    // port: src/core/symbol-linker.ts#initializedKind@24594fde80c7
    pub(super) fn initialized_kind(&self, name: Text, key_of: &dyn Fn(Text) -> Res<Text>, in_route: bool) -> Res<Option<Text>> {
        let (cx, run) = (self.cx(), self.cx().run);
        let mut made = self.locals(name).filter(|seen| seen.from().is_some() && seen.written(run).is_empty());
        let Some(first) = made.next() else { return Ok(None) };
        let is_awaited = |seen: &&SeenLocal<'m>| seen.local.awaited == Some(true);
        let declared_by = |seen: &SeenLocal<'m>| {
            let chain = seen.from().and_then(|from| self.chain(self.text(from))).filter(|chain| chain.len() <= MAX_RECEIVER_CHAIN + 1);
            let declared = chain.map_or(Ok(None), |chain| cx.chain_declared_type(self.place(), &chain, 0))?;
            Res::Ok(declared.map(|declared| Written { text: declared.written, file: declared.file }))
        };
        // An awaited local holds what the effect gives. A generic result that the async types of the language do not open
        // (`Box[Update]`, a wrapper of the project) holds an element that is not named here.
        if let Some(awaited) = Some(first).filter(is_awaited).or_else(|| made.find(is_awaited)) {
            let Some(declared) = declared_by(awaited)? else { return Ok(None) };
            let read = self.awaited_held(declared, true);
            if read.wrapped {
                return read.written.filter(|held| !held.is_empty()).map(|held| key_of(run.texts.keep(held))).transpose();
            }
        }
        // What a case of a route binds is read from the list of the site, never from that of the callable, of which the first counts.
        if in_route {
            let Some(declared) = declared_by(first)? else { return Ok(None) };
            let held = self.awaited_held(declared, is_awaited(&first)).written.filter(|held| !held.is_empty());
            let is_class = |held: &&str| run.texts.find(type_head_name(held)).is_some_and(|head| !cx.tables.class_files.of(head).is_empty());
            return held.filter(is_class).map(|held| key_of(run.texts.keep(held))).transpose();
        }
        class_of(cx.scoped_name(self.place(), name, 0, None)?).map(|class| key_of(class.name)).transpose()
    }

    /// What a local that is made from a call holds of its declared result: with the async types of the language opened where it is
    /// awaited. Where a generic type is left, a generator binds the one element of it and nothing else is known (`awaitedHeld`,
    /// symbol-linker.ts:5689).
    // port: src/core/symbol-linker.ts#awaitedHeld@4ada736bcfbd
    fn awaited_held(&self, declared: Written, awaited: bool) -> Held<'r> {
        let (cx, run) = (self.cx(), self.cx().run);
        let written = trim(self.text(declared.text));
        if !awaited {
            return Held { written: Some(written), wrapped: false };
        }
        let types = run.facts_for(run.language_of(declared.file)).and_then(|facts| facts.async_result_types).unwrap_or_default();
        let held = awaited_type(run, written, types.of(run.model()));
        if held != written || !held.contains(['<', '[']) {
            return Held { written: Some(held), wrapped: false };
        }
        let binds = run.call_facts(self.language()).is_some_and(|calls| calls.generator_binds_element.is_some());
        Held { written: if binds { cx.sole_type_argument(held) } else { None }, wrapped: true }
    }

    /// What the method of the class declares, for the type of an argument. An overloaded one says it too, where every overload
    /// declares one generic type over other arguments (`Ticket<T, Void> of(Class<T>)`, `Ticket<T, O> of(Class<T>, O)`): that type
    /// with wildcards for its arguments (`argumentMethodReturn`, symbol-linker.ts:20665).
    // port: src/core/symbol-linker.ts#argumentMethodReturn@24ee25245ef4
    fn argument_method_return(&self, class: TypeRef, method: Text) -> Res<Option<DeclaredType>> {
        let (cx, texts) = (self.cx(), &self.cx().run.texts);
        if let Some(one) = cx.method_declared_return(class, method)? {
            return Ok(Some(one));
        }
        let Some(hit) = cx.find_method_in_class(class.name, class.file, method, None, MemberSide::Instance, false)? else { return Ok(None) };
        let overloads = cx.definition_of(hit).and_then(|def| cx.rest_of(*def).overloads.clone());
        let results: Vec<&str> =
            overloads.iter().flat_map(|own| own.borrow().iter().map(|own| own.returned).collect::<Vec<_>>()).map(returned_text(texts)).collect();
        let head_of = |result: &'r str| result.find(['<', '[']).map_or("", |open| &result[..=open]);
        let Some(first) = results.first() else { return Ok(None) };
        let (head, count) = (head_of(first), type_arguments_of(first).len());
        if head.is_empty() || count == 0 || results.iter().any(|result| head_of(result) != head || type_arguments_of(result).len() != count) {
            return Ok(None);
        }
        let written = [head, &vec!["_"; count].join(", "), if head.ends_with('[') { "]" } else { ">" }].concat();
        Ok(Some(DeclaredType { written: texts.keep(&written), file: hit.file, type_parameters: None, by: None }))
    }
}

fn returned_text<'r>(texts: &'r link_api::Texts) -> impl Fn(Option<Text>) -> &'r str {
    |returned| returned.map_or("", |returned| trim(texts.get(returned)))
}

/// Whether the local holds all of what its initializer gives.
fn gives_whole(local: &FunctionInfoLocalTypes, called: bool, model: &model::Model) -> bool {
    let of_part = local.element(model).is_some() || local.iterator(model).is_some() || local.destructured(model).is_some();
    let nested = local.from_index.is_some() || local.from_inner(model).is_some();
    !of_part && !nested && local.soft(model).is_none() && (called || said(local.called_as(model)).is_none())
}

impl<'m> Picking<'_, '_, 'm> {
    /// The types that the call which runs a function hands it, an element that is not known as None.
    pub(super) fn handed_types(&self, handed: &'m CallInfoHanded, site: &CallSite<'m>, link: &Link) -> Res<Option<Vec<Option<Written>>>> {
        Argument { picking: self, link: *link, site }.handed_types(Given::of_reference(self.cx, handed))
    }
}
