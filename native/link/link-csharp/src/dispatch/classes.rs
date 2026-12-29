use link_api::{NumberMap, Res, Run, Text};
use link_shared::dispatch::DispatchCx;
use model::{ClassInfo, FileId, FunctionInfo};
use std::rc::Rc;

/// A class of a file by its place in the file's list. A part of a partial class is one of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ClassAt {
    pub file: FileId,
    place: usize,
}

impl ClassAt {
    pub fn class<'m>(self, cx: &DispatchCx<'_, 'm>) -> &'m ClassInfo {
        &cx.run.analysis(self.file).classes.of(cx.run.model())[self.place]
    }
}

/// The classes of the files that a resolver sees, by their name and in the order of the files.
pub(super) struct Classes(NumberMap<Text, Vec<ClassAt>>);

impl Classes {
    pub fn of(cx: &DispatchCx) -> Res<Rc<Self>> {
        cx.seen.once(|| {
            let mut by_name: NumberMap<Text, Vec<ClassAt>> = NumberMap::default();
            for (at, class) in each_class(cx) {
                by_name.entry(cx.run.class_name(class)).or_default().push(at);
            }
            Ok(Classes(by_name))
        })
    }

    pub fn named(&self, name: Text) -> &[ClassAt] {
        self.0.get(&name).map_or(&[], |classes| classes)
    }

    /// Those of a name as a type is written.
    pub fn written(&self, cx: &DispatchCx, name: &str) -> &[ClassAt] {
        cx.run.texts.find(name).map_or(&[], |name| self.named(name))
    }
}

/// Every class, in the order of the files.
pub(super) fn each_class<'c, 'r, 'm>(cx: &'c DispatchCx<'r, 'm>) -> impl Iterator<Item = (ClassAt, &'m ClassInfo)> + use<'c, 'r, 'm> {
    let model = cx.run.model();
    cx.files().flat_map(move |file| {
        let classes = file.classes.of(model).iter().enumerate();
        classes.map(move |(place, class)| (ClassAt { file: file.file_path, place }, class))
    })
}

/// A function of a file, or a method with its class.
#[derive(Clone, Copy)]
pub(super) struct Callable<'m> {
    pub file: FileId,
    pub class: Option<&'m ClassInfo>,
    pub function: &'m FunctionInfo,
}

impl Callable<'_> {
    pub fn symbol(&self, run: &Run) -> Text {
        self.class.map_or(self.function.name.into(), |class| run.texts.member(run.class_name(class), self.function.name))
    }
}

/// Every function and method, in the order of the files. The functions of a file come before the methods of its classes.
pub(super) fn each_callable<'c, 'r, 'm>(cx: &'c DispatchCx<'r, 'm>) -> impl Iterator<Item = Callable<'m>> + use<'c, 'r, 'm> {
    let model = cx.run.model();
    cx.files().flat_map(move |file| {
        let functions = file.functions.of(model).iter().map(|function| (None, function));
        let methods = file.classes.of(model).iter().flat_map(move |class| class.methods.of(model).iter().map(move |method| (Some(class), method)));
        functions.chain(methods).map(|(class, function)| Callable { file: file.file_path, class, function })
    })
}
