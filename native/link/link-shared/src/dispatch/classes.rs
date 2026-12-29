use super::DispatchCx;
use link_api::{NumberMap, Run, Text};
use model::{ClassInfo, FileAnalysis, FileId};
use std::convert::Infallible;
use std::rc::Rc;

/// A class of a file by its place in the file's list. A part of a class that several files declare is one of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ClassAt {
    pub file: FileId,
    place: usize,
}

impl ClassAt {
    pub fn class<'m>(self, run: &Run<'m>) -> &'m ClassInfo {
        &run.analysis(self.file).classes.of(run.model())[self.place]
    }
}

/// The classes that a resolver sees by a key, those of one key in the order of the files.
pub struct Classes(NumberMap<Text, Vec<ClassAt>>);

impl Classes {
    /// All of them by their name, made once for the resolvers of the same languages.
    pub fn of(cx: &DispatchCx) -> Rc<Self> {
        let by_name = || Ok::<_, Infallible>(Classes::by(cx, |_, class| Some(cx.run.class_name(class))));
        let Ok(classes) = cx.seen.once(by_name);
        classes
    }

    /// Those that `key` gives one: of one language, of one kind, by their name in small letters.
    pub fn by<'m>(cx: &DispatchCx<'_, 'm>, key: impl Fn(&'m FileAnalysis, &'m ClassInfo) -> Option<Text>) -> Self {
        let mut classes: NumberMap<Text, Vec<ClassAt>> = NumberMap::default();
        for (at, class) in each_class(cx) {
            if let Some(key) = key(cx.run.analysis(at.file), class) {
                classes.entry(key).or_default().push(at);
            }
        }
        Classes(classes)
    }

    pub fn named(&self, key: Text) -> &[ClassAt] {
        self.0.get(&key).map_or(&[], |classes| classes)
    }

    /// Those of a key as the source writes it.
    pub fn written(&self, run: &Run, key: &str) -> &[ClassAt] {
        run.texts.find(key).map_or(&[], |key| self.named(key))
    }
}

/// Every class that a resolver sees, in the order of the files.
pub fn each_class<'c, 'r, 'm>(cx: &'c DispatchCx<'r, 'm>) -> impl Iterator<Item = (ClassAt, &'m ClassInfo)> + use<'c, 'r, 'm> {
    let model = cx.run.model();
    cx.files().flat_map(move |file| {
        let classes = file.classes.of(model).iter().enumerate();
        classes.map(move |(place, class)| (ClassAt { file: file.file_path, place }, class))
    })
}
