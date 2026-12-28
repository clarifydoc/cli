//! What the type arguments of a receiver and of a class say of each other.

use super::requirements::owner_of_member;
use crate::basics::names::is_value_key;
use crate::contracts::class_type_parameters;
use crate::shape::is_plain_name;
use crate::tail::fanouts::requirement::own_params;
use crate::tail::MethodRef;
use crate::visible::packages::project_of;
use crate::{Cx, Link, Res, TypeRef};
use link_api::{NumberSet, Text};
use link_shared::services::bases_of;
use model::{trim, ClassInfo, ClassInfoKind, FileId, ParamInfo};

/// A type argument that says which type it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum TypeIdentity {
    /// A class of the project.
    Class(TypeRef),
    /// The key that every spelling of a value has.
    Value(Text),
}

/// `written.trim().replace(/\?$/, "")`.
fn without_mark(written: &str) -> &str {
    let written = trim(written);
    written.strip_suffix('?').unwrap_or(written)
}

impl<'m> Cx<'_, 'm> {
    /// The type that a type argument names in the file. `None` where it may stand for several or cannot be read: a type
    /// parameter of the file, a wildcard, an array, an alias, a type of a library.
    // port: src/core/symbol-linker.ts#typeArgumentIdentity@250e7df741b5
    fn type_argument_identity(self, file: FileId, written: Text) -> Res<Option<TypeIdentity>> {
        self.caches.tail.values.type_identities.get_or_try((file, written), || {
            let (run, texts) = (self.run, &self.run.texts);
            let written = texts.get(written);
            let Some((head, _)) = self.parse_generic_type(without_mark(written)) else { return Ok(None) };
            let spelled = texts.get(head);
            // The name whole: `Other.Goal` names its owner too, which the last name alone does not tell.
            if !is_plain_name(spelled) || !trim(written).starts_with(spelled) {
                return Ok(None);
            }
            if self.type_parameter_names_of(file).contains(head) || self.is_alias_name(head) {
                return Ok(None);
            }
            let project = project_of(run, file);
            let (name, at) = match self.imported_type_ref(head, file, project)? {
                Some(renamed) => renamed,
                None => (head, self.locate_class(head, file, project)?),
            };
            let class = at.map(|file| TypeRef { name, file });
            if let Some((class, info)) = class.and_then(|class| Some((class, self.class_info(class)?))) {
                return Ok((info.kind != Some(ClassInfoKind::Type)).then_some(TypeIdentity::Class(class)));
            }
            if !self.tables.class_files.of(name).is_empty() {
                return Ok(None);
            }
            let key = run.ask(run.language_of(file)).calls().map_or(Ok(None), |calls| calls.overload_type_key())?;
            let value = key.map_or(spelled.into(), |key| key(spelled));
            Ok(is_value_key(run, &value, &[]).then(|| TypeIdentity::Value(texts.keep(&value))))
        })
    }

    /// Whether two type arguments are two types of which neither stands for the other in any language: not one class, none
    /// above the other, and no interface of which the other has every member (where interfaces are met by shape it is one).
    // port: src/core/symbol-linker.ts#typesApart@fe7b61c2a983
    fn types_apart(self, a: TypeIdentity, b: TypeIdentity) -> Res<bool> {
        let (a, b) = match (a, b) {
            _ if a == b => return Ok(false),
            (TypeIdentity::Class(a), TypeIdentity::Class(b)) => (a, b),
            _ => return Ok(true),
        };
        self.caches.tail.values.types_apart.get_or_try((a, b), || {
            let (above_a, above_b) = (self.types_above(a)?, self.types_above(b)?);
            let (members_a, members_b) = (self.member_names(&above_a), self.member_names(&above_b));
            let is_interface = |class| self.class_info(class).is_some_and(|class| class.kind == Some(ClassInfoKind::Interface));
            let has_all = |all: &NumberSet<Text>, of: &[Text]| of.iter().all(|name| all.contains(name));
            let set = |names: &[Text]| names.iter().copied().collect::<NumberSet<Text>>();
            Ok(!above_a.contains(&b)
                && !above_b.contains(&a)
                && !(is_interface(a) && has_all(&set(&members_b), &members_a))
                && !(is_interface(b) && has_all(&set(&members_a), &members_b)))
        })
    }

    /// The class and all that it is, by the bases of each of its parts.
    fn types_above(self, class: TypeRef) -> Res<Vec<TypeRef>> {
        let Some(id) = self.class_of(class) else { return Ok(Vec::new()) };
        let mut above = Vec::new();
        let mut add = |written: &str| -> Res<()> {
            above.extend(self.closed_ancestors(written, class.file)?.into_iter().map(|(above, _)| above));
            Ok(())
        };
        add(self.run.texts.get(class.name))?;
        for part in self.other_parts(id, class.file) {
            bases_of(part.of(self.run.model()), self.run).try_for_each(&mut add)?;
        }
        Ok(above)
    }

    /// The names of the properties and methods that these classes have.
    fn member_names(self, classes: &[TypeRef]) -> Vec<Text> {
        let model = self.run.model();
        let of = |class: &TypeRef| self.class_info(*class);
        let names = |class: &'m ClassInfo| {
            let properties = class.properties.of(model).iter().map(|property| property.name.into());
            properties.chain(class.methods.of(model).iter().map(|method| method.name.into()))
        };
        classes.iter().filter_map(of).flat_map(names).collect()
    }

    /// What the type that the receiver of a call is written with closes the type parameters of the interface of a requirement
    /// over, in their order. Only where it names that interface itself, so that its arguments are read where they are written.
    /// `None` where nothing tells one.
    // port: src/core/symbol-linker.ts#receiverTypeArguments@d97f75ed9cd5
    pub(super) fn receiver_type_arguments(self, link: &Link, above: TypeRef) -> Res<Option<Vec<Option<TypeIdentity>>>> {
        let run = self.run;
        let Some(interface) = self.class_info(above) else { return Ok(None) };
        let count = class_type_parameters(run, interface).of(run.model()).len();
        if count == 0 {
            return Ok(None);
        }
        let Some(written) = self.written_receiver_type(link)? else { return Ok(None) };
        let Some((name, args)) = self.parse_generic_type(without_mark(run.texts.get(written))) else { return Ok(None) };
        if name != self.plain(interface.name.into()) || args.len() != count {
            return Ok(None);
        }
        let args = args.into_iter().map(|arg| self.type_argument_identity(link.source_file, arg)).collect::<Res<Vec<_>>>()?;
        Ok(args.iter().any(Option::is_some).then_some(args))
    }

    /// Whether the method `body` may run for a receiver that closes the interface of the requirement over `wanted`. Not where
    /// its class states the interface for other types only (`FoulHandler : Handler<Foul>` for a `Handler<Goal>`), nor where it
    /// takes another type where the requirement takes that parameter (`handle(event: Foul)`), which also tells apart the two
    /// methods of a class that states the interface twice. An argument is read from the bases that the class itself writes: one
    /// that it inherits stands in the words of another file and tells nothing.
    // port: src/core/symbol-linker.ts#mayCloseOver@f75dfc8d8f9e
    pub(super) fn may_close_over(self, body: MethodRef, requirement: MethodRef, wanted: &[Option<TypeIdentity>]) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let (interface, class) = (self.class_of(owner_of_member(self, requirement)), self.class_of(owner_of_member(self, body)));
        let Some((interface, class)) = interface.zip(class) else { return Ok(true) };
        let names: Vec<Text> = class_type_parameters(run, interface.of(model)).of(model).iter().map(|name| Text::from(*name)).collect();
        // Whether what the file of the body writes is another type than the receiver has for the parameter of the name.
        let is_other = |name: Option<Text>, written: Option<Text>| -> Res<bool> {
            let place = names.iter().position(|known| Some(*known) == name);
            let Some((want, written)) = place.and_then(|place| *wanted.get(place)?).zip(written.and_then(Text::said)) else { return Ok(false) };
            self.type_argument_identity(body.file, written)?.map_or(Ok(false), |own| self.types_apart(want, own))
        };
        let own_params_of = |method: MethodRef| -> Vec<&'m ParamInfo> {
            let at_line = self.functions_by_symbol(method.file, method.symbol).find(|function| function.of(model).line == method.line);
            at_line.map_or_else(Vec::new, |function| own_params(run, function.of(model)).collect())
        };
        let (asks, takes) = (own_params_of(requirement), own_params_of(body));
        if asks.len() == takes.len() {
            for (asked, taken) in asks.into_iter().zip(takes) {
                let stated = asked.type_parameter(model).map(Text::from);
                let name = stated.or_else(|| run.texts.find(trim(run.text(asked.r#type?))));
                if is_other(name, taken.r#type.map(Text::from))? {
                    return Ok(false);
                }
            }
        }
        let ways = self.type_arguments_over(class, body.file, interface, requirement.file)?;
        if ways.is_empty() {
            return Ok(true);
        }
        let stated: Vec<Text> = bases_of(class.of(model), run).filter_map(|base| self.parse_generic_type(base)).flat_map(|(_, args)| args).collect();
        for way in ways.iter() {
            let mut fits = true;
            for name in &names {
                let argument = way.iter().find(|(of, _)| of == name).map(|(_, argument)| *argument).filter(|argument| stated.contains(argument));
                if is_other(Some(*name), argument)? {
                    fits = false;
                    break;
                }
            }
            if fits {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
