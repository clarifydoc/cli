//! The type that a field of a class is declared with, and what the receiver of an extension is.

use crate::calls::Written;
use crate::languages::{companion_pairs, types_span_files};
use crate::members::computed::SELF_HEADS;
use crate::tables::bare_class_name;
use crate::type_files::bases::MAX_BASE_DEPTH;
use crate::type_files::Classes;
use crate::{Cx, Point, Res, Segment, Told, TypeRef};
use link_api::Text;
use link_shared::dir_with_slash;
use model::{said, ClassInfo, FileId, FunctionInfo, Id};

impl<'m> Cx<'_, 'm> {
    /// The steps of a receiver as they are written (`league.club.keeper`).
    // port: src/core/symbol-linker.ts#dottedPath@48295685a217
    pub(crate) fn dotted_path(self, segments: &[Segment]) -> Res<Text> {
        let names: Vec<&str> = segments.iter().map(|step| self.run.texts.get(step.name)).collect();
        Ok(self.run.texts.keep(&names.join(".")))
    }

    /// The type that a field of the class, of one of its bases or of a part of it in another file of the folder is declared with.
    /// A name that two parts declare with different types decides nothing. Without `with_promoted` only what the class and its
    /// bases declare: who goes through embedded types asks each one in turn.
    // port: src/core/symbol-linker.ts#fieldDeclaredType@4d3fab8d3259
    pub(crate) fn field_declared_type(self, class: (Text, Option<FileId>), name: Text, with_promoted: bool) -> Res<Option<Written>> {
        let (run, tables) = (self.run, self.tables);
        let Some(mut file) = class.1 else { return Ok(None) };
        let mut class_name = class.0;
        let key = self.name_key(run.language_of(file), name);
        let mut seen = Vec::new();
        while seen.len() < MAX_BASE_DEPTH {
            let here = TypeRef { name: class_name, file };
            if seen.contains(&here) {
                return Ok(None);
            }
            seen.push(here);
            let (folder, language) = (dir_with_slash(run.path(file)), run.language_of(file));
            let mut parts: Vec<FileId> = Vec::new();
            if types_span_files(run, language) {
                let beside = tables.class_files.of(class_name).iter().copied();
                parts.extend(beside.filter(|part| dir_with_slash(run.path(*part)) == folder && run.language_of(*part) == language));
            }
            if !parts.contains(&file) {
                parts.insert(0, file);
            }
            // Of several parts that declare one type the last one is where it is written.
            let mut found: Option<Written> = None;
            for part in parts {
                for declared in self.field_types_in(TypeRef { name: class_name, file: part }, key)? {
                    if found.is_some_and(|found| found.text != declared) {
                        return Ok(None);
                    }
                    found = Some(Written { text: declared, file: part });
                }
            }
            if found.is_some() {
                return Ok(found);
            }
            if with_promoted {
                match self.promoted_field_type(here, name)? {
                    Told::Is(promoted) => return Ok(Some(promoted)),
                    Told::Nothing => return Ok(None),
                    Told::Unsaid => {}
                }
            }
            let base = self.class_info(here).and_then(|class| said(class.extends)).map(|base| run.text(base));
            let Some(base) = base.map(|base| base.strip_prefix("::").unwrap_or(base)).filter(|base| !base.is_empty()) else {
                return self.library_field_type(class, name);
            };
            let Some(base_file) = self.file_of_supertype(base, file, self.class_of(here), None)? else { return self.library_field_type(class, name) };
            class_name = self.declared_type_name(base_file, run.texts.keep(bare_class_name(base)))?;
            file = base_file;
        }
        Ok(None)
    }

    /// The type that each declaration of the class in its file states of the member; none of one that states none.
    fn field_types_in(self, class: TypeRef, key: Text) -> Res<Vec<Text>> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(class.file);
        let declared: Classes =
            if companion_pairs(run, language) { self.companion_classes(class.file, class.name)? } else { self.class_of(class).into_iter().collect() };
        let stated = |declared: &Id<ClassInfo>| {
            let own = declared.of(model);
            own.properties.of(model).iter().filter(|field| self.name_key(language, field.name.into()) == key).find_map(|field| said(field.r#type))
        };
        Ok(declared.iter().filter_map(stated).map(Text::from).collect())
    }

    /// What the implicit `this` of an extension is: its receiver, a parameter that the plugin names so
    /// (`fun Garage.total() = bay.count()`).
    // port: src/core/symbol-linker.ts#receiverPoint@57afdea4c880
    pub(crate) fn receiver_point(self, file: FileId, callable: Option<Id<FunctionInfo>>) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let params = callable.map_or(&[][..], |callable| callable.of(model).params.of(model));
        let receiver = params.iter().find(|param| param.is_receiver(model) == Some(true) && SELF_HEADS.contains(&run.text(param.name)));
        let written = receiver.and_then(|receiver| receiver.r#type).map(|written| run.text(written));
        let Some(type_name) = self.receiver_type_name(written, run.language_of(file), false) else { return Ok(None) };
        let found = self.type_ref_for(type_name, file, run.analysis(file).project_id.into(), None, Told::Unsaid)?;
        Ok(found.map(|found| {
            let this = Point::of_type(found.class.name, Some(found.class.file), run.texts.keep("this"), Text::EMPTY);
            Point { by_owner: found.by_owner, container: Some(false), ..this }
        }))
    }

    /// The member of the type that an extension extends, read by its bare name. An extension has no fields of its own, so
    /// those of its receiver come before any class that the file declares.
    // port: src/core/symbol-linker.ts#receiverMember@cbef6e904613
    pub(super) fn receiver_member(self, file: FileId, callable: Option<Id<FunctionInfo>>, name: Text) -> Res<Option<Point>> {
        let tables = self.tables;
        let Some(this) = self.receiver_point(file, callable)? else { return Ok(None) };
        let members = this.type_file.and_then(|at| tables.member_types.of(at, this.type_name));
        let member = self.name_key(self.run.language_of(file), name);
        Ok(members.and_then(|members| members.get(member)).map(|point| *tables.points.of(*point)))
    }
}
