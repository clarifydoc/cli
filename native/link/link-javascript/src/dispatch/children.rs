//! The file of the component that a tag stands for, as the resolvers of the scripts find it.

use super::namespace_tags::{Tag, TagSources};
use crate::components::{Among, AppWide, TagsOf};
use crate::prop_values::{PropBindings, PropLiterals};
use link_api::{NotAnswered, Run, Text};
use link_shared::dispatch::DispatchCx;
use model::{FileAnalysis, FileId};
use std::rc::Rc;

/// The files of a resolver, with their components as [`TagSources`] has them.
pub struct Viewed<'c, 'r, 'm> {
    pub cx: &'c DispatchCx<'r, 'm>,
    sources: Rc<TagSources>,
}

impl<'c, 'r, 'm> Viewed<'c, 'r, 'm> {
    pub fn of(cx: &'c DispatchCx<'r, 'm>) -> Result<Self, NotAnswered> {
        Ok(Viewed { cx, sources: TagSources::of(cx)? })
    }
}

impl<'m> Among<'m> for Viewed<'_, '_, 'm> {
    fn run(&self) -> &Run<'m> {
        self.cx.run
    }

    fn files(&self) -> impl Iterator<Item = &'m FileAnalysis> {
        self.cx.files()
    }

    fn resolve_target(&self, source: &str, from: FileId) -> Result<Option<FileId>, NotAnswered> {
        self.cx.resolve_target(source, from)
    }

    fn components<'t>(&'t self, user: &'m FileAnalysis) -> impl DoubleEndedIterator<Item = Tag<'t, 'm>>
    where
        'm: 't,
    {
        self.sources.components(self.cx.run, user)
    }
}

/// The components that the tags of a file stand for. There are two ways to ask, and the TypeScript has both:
///
/// - [`Children::tags_of`] by the name of a tag, from the last import of that name (`subByKey`);
/// - [`Children::child`] by a component that the file lists, from the import of that very entry.
pub struct Children<'c, 'r, 'm> {
    viewed: Viewed<'c, 'r, 'm>,
    app_wide: Rc<AppWide>,
}

impl<'c, 'r, 'm> Children<'c, 'r, 'm> {
    /// What the app registers and what Nuxt finds is made once for all resolvers of the same languages.
    pub fn of(cx: &'c DispatchCx<'r, 'm>) -> Result<Self, NotAnswered> {
        let viewed = Viewed::of(cx)?;
        let app_wide = cx.seen.once(|| AppWide::among(&viewed))?;
        Ok(Children { viewed, app_wide })
    }

    /// The components of a file in their order, those of the whole app among them.
    pub fn components(&self, user: &'m FileAnalysis) -> impl DoubleEndedIterator<Item = Tag<'_, 'm>> + use<'_, 'c, 'r, 'm> {
        self.viewed.components(user)
    }

    /// The tags of a file by their name. Ask once for a file, not for each tag.
    pub fn tags_of(&self, user: &'m FileAnalysis) -> TagsOf<'_, 'm, Viewed<'c, 'r, 'm>> {
        self.app_wide.tags_of(&self.viewed, user)
    }

    /// The file of a component that the file lists: what its own import names, and only where it has none what the app registers,
    /// then what Nuxt finds.
    pub fn child(&self, user: &FileAnalysis, tag: Tag) -> Result<Option<FileId>, NotAnswered> {
        match tag.source.filter(|_| tag.info.global.is_none()) {
            Some(source) => self.viewed.cx.resolve_target(source, user.file_path),
            None => Ok(self.app_wide.file(self.viewed.cx.run, user, self.viewed.cx.run.text(tag.info.name))),
        }
    }

    /// [`crate::prop_values::prop_literals`] among the files of the resolver (`propLiterals`).
    pub fn prop_literals(&self, child: FileId, prop: Text) -> Result<PropLiterals, NotAnswered> {
        let bindings = self.viewed.cx.seen.once(|| PropBindings::among(&self.viewed, &self.app_wide))?;
        bindings.literals(&self.viewed, child, prop)
    }
}
