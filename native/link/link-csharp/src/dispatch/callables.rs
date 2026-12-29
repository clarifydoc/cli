use link_api::Run;
use link_shared::dispatch::{functions_of, DispatchCx, Spot};
use model::{ClassInfo, FileId, FunctionInfo};

/// A function of a file, or a method with its class.
#[derive(Clone, Copy)]
pub(super) struct Callable<'m> {
    pub file: FileId,
    pub class: Option<&'m ClassInfo>,
    pub function: &'m FunctionInfo,
}

impl Callable<'_> {
    pub fn spot(&self, run: &Run) -> Spot {
        Spot::of_method(run, self.file, self.class, self.function)
    }
}

/// Every function and method, in the order of the files. The functions of a file come before the methods of its classes.
pub(super) fn each_callable<'c, 'r, 'm>(cx: &'c DispatchCx<'r, 'm>) -> impl Iterator<Item = Callable<'m>> + use<'c, 'r, 'm> {
    cx.files().flat_map(|file| functions_of(cx.run, file).map(|(class, function)| Callable { file: file.file_path, class, function }))
}
