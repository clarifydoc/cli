//! Members that a class computes: their type is that at the end of a chain which their body gives back.

use super::lookup::Making;
use super::types::Members;
use crate::classes::declaration::is_constructor;
use crate::languages::same_type_space;
use crate::tables::{MemberTypes, Point, Points, TypeRef};
use crate::Res;
use link_api::{NumberTable, Text};
use model::{ClassInfo, FileAnalysis, FileId, Str};
use std::cell::OnceCell;

/// A chain through other computed members needs a round for each. More are not made.
const ROUNDS: usize = 3;

/// The words for the object itself, whatever the language (`SELF_HEADS`).
const SELF_HEADS: [&str; 7] = ["this", "self", "Self", "$this", "cls", "Me", "me"];

/// A property without a type whose body gives back what a chain leads to.
struct Computed<'m> {
    file: &'m FileAnalysis,
    class: &'m ClassInfo,
    name: Str,
    chain: &'m str,
}

/// The functions by their name, each with its file and the type it says it returns.
type Returning = NumberTable<Text, Vec<TypeRef>>;

/// A member typed by the chain it gives back (a `@property` of Python that returns `self.repos.injury_reports`): the chain is
/// walked over the members that are typed so far. A subclass has the computed ones of its bases too.
pub(super) fn add_computed(making: &Making, made: &mut Members) -> Res<()> {
    let (cx, run, model) = (making.cx, making.run(), making.run().model());
    let mut computed = Vec::new();
    for file in making.files() {
        for class in file.classes.of(model) {
            for property in class.properties.of(model).iter().filter(|property| property.r#type.is_none_or(|written| run.text(written).is_empty())) {
                if let Some(chain) = property.from(model).map(|from| run.text(from)).filter(|chain| !chain.is_empty()) {
                    computed.push(Computed { file, class, name: property.name, chain });
                }
            }
        }
    }
    let returning = OnceCell::new();
    let mut computed_at: NumberTable<(FileId, Text), ()> = NumberTable::default();
    for _ in 0..ROUNDS {
        let mut progressed = false;
        for member in &computed {
            let (file, class) = (member.file.file_path, run.class_name(member.class));
            let name = cx.name_key(member.file.language, member.name.into());
            if made.types.of(file, class).is_some_and(|members| members.get(name).is_some()) {
                continue;
            }
            let Some(found) = end_of(making, made, member, &returning)? else { continue };
            let point = made.points.add(Point::of_type(found.name, Some(found.file), member.name.into(), class));
            let members = members_of(&mut made.types, file, class);
            made.types.at_mut(members).set(name, point);
            computed_at.set((file, class), ());
            progressed = true;
        }
        if !progressed {
            break;
        }
    }
    if computed_at.is_empty() {
        return Ok(());
    }
    for file in making.files() {
        for id in file.classes.ids() {
            let class = TypeRef { name: run.class_name(id.of(model)), file: file.file_path };
            let mut seen = vec![class];
            let mut next = making.base_of(id, file.file_path)?;
            while let Some(base) = next.filter(|base| !seen.contains(base)) {
                seen.push(base);
                if computed_at.get((base.file, base.name)).is_some() {
                    hand_down(made, base, class);
                }
                next = match making.declared(base.file, base.name) {
                    Some(id) => making.base_of(id, base.file)?,
                    None => None,
                };
            }
        }
    }
    Ok(())
}

/// The members of the base that the class has none of its own for are its members too.
fn hand_down(made: &mut Members, base: TypeRef, class: TypeRef) {
    let rows = made.types.of(base.file, base.name).map_or_else(Vec::new, |members| members.rows().to_vec());
    let own = members_of(&mut made.types, class.file, class.name);
    for (name, point) in rows {
        if made.types.at(own).get(name).is_none() {
            let point = Point { consumer: class.name, ..made.points.of(point).clone() };
            let point = made.points.add(point);
            made.types.at_mut(own).set(name, point);
        }
    }
}

fn members_of(types: &mut MemberTypes, file: FileId, class: Text) -> crate::tables::MembersId {
    types.id_of(file, class).unwrap_or_else(|| {
        let members = types.add(NumberTable::default());
        types.set(file, class, members);
        members
    })
}

/// The class at the end of the chain. It starts at the class that a function returns (`get_repositories().tactics`), at the
/// object itself, or at a parameter of the constructor (`self.items = repos.shopping_items`), which is a member by now.
fn end_of(making: &Making, made: &Members, member: &Computed, returning: &OnceCell<Returning>) -> Res<Option<TypeRef>> {
    let (cx, run, model) = (making.cx, making.run(), making.run().model());
    let (file, class) = (member.file.file_path, run.class_name(member.class));
    let mut steps = member.chain.split('.');
    let head = steps.next().unwrap_or_default();
    let is_word = |name: &&str| !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_');
    let mut at = if let Some(function) = head.strip_suffix("()").filter(is_word) {
        returned_class(making, function, file, returning)?
    } else if SELF_HEADS.contains(&head) {
        Some(TypeRef { name: class, file })
    } else {
        let takes = || {
            member
                .class
                .methods
                .of(model)
                .iter()
                .any(|method| is_constructor(run, method, member.class) && method.params.of(model).iter().any(|param| run.text(param.name) == head))
        };
        let known = |name: &str| typed_with(&made.types, &made.points, TypeRef { name: class, file }, cx.name_key(member.file.language, run.texts.keep(name)));
        (member.chain.contains('.') && takes()).then(|| known(head)).flatten()
    };
    for step in steps {
        let Some(from) = at else { break };
        at = typed_with(&made.types, &made.points, from, cx.name_key(run.language_of(from.file), run.texts.keep(step)));
    }
    Ok(at.filter(|at| at.name != Text::EMPTY))
}

/// The class of a member, where its file is known.
fn typed_with(types: &MemberTypes, points: &Points, class: TypeRef, member: Text) -> Option<TypeRef> {
    let point = points.of(*types.of(class.file, class.name)?.get(member)?);
    point.type_file.map(|file| TypeRef { name: point.type_name, file })
}

/// The class that the one function of the name returns which code of the file can call.
fn returned_class(making: &Making, function: &str, near: FileId, returning: &OnceCell<Returning>) -> Res<Option<TypeRef>> {
    let run = making.run();
    let returning = link_api::once_or_try(returning, || returning_functions(making))?;
    let Some(known) = run.texts.find(function).and_then(|function| returning.get(function)) else { return Ok(None) };
    let mut seen = known.iter().filter(|returned| same_type_space(run, near, returned.file));
    let (Some(returned), None) = (seen.next(), seen.next()) else { return Ok(None) };
    let file = making.file_of(returned.name, returned.file, false, None, None)?;
    Ok(file.map(|file| TypeRef { file, ..*returned }))
}

fn returning_functions(making: &Making) -> Res<Returning> {
    let run = making.run();
    let mut returning = Returning::default();
    for file in making.files() {
        for function in file.functions.of(run.model()) {
            let written = function.return_type.map(|written| run.text(written));
            let Some(name) = making.cx.receiver_type_name(written, file.language, false)?.filter(|name| *name != Text::EMPTY) else { continue };
            let returned = TypeRef { name, file: file.file_path };
            match returning.get_mut(function.name.into()) {
                Some(known) => known.push(returned),
                None => returning.set(function.name.into(), vec![returned]),
            }
        }
    }
    Ok(returning)
}
