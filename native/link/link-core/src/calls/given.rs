//! What the rules answer each other: the type that a name is declared with, the class that a path leads to, the function that
//! made a value. Each is a value of numbers, so that who asks holds no borrow while it asks on.

use super::Segment;
use crate::tables::Point;
use crate::{Site, SymbolDef, TypeRef};
use link_api::Text;
use model::{ClassInfo, FileId, FunctionInfo, Id, ModuleBindingInfo, Num, ParamInfo};
use std::rc::Rc;

/// The steps of a receiver. Shared, because who holds a chain asks for parts of it again and again.
pub(crate) type Chain = Rc<[Segment]>;

/// A type as it is written, and the file it is written in, whose names it means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Written {
    pub text: Text,
    pub file: FileId,
}

/// The type that a step of a chain is declared with (`chainDeclaredType`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DeclaredType {
    pub written: Text,
    pub file: FileId,
    pub type_parameters: Option<Rc<[Text]>>,
    /// The function that states it.
    pub by: Option<SymbolDef>,
}

/// The value that a call is made on, for a function that returns `this` or a type parameter (`ResultReceiver`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Receiver {
    pub type_name: Text,
    pub type_file: Option<FileId>,
    /// The class that the caller stands in; empty for none.
    pub consumer: Text,
    /// The class itself is the receiver and no value of it.
    pub class_side: bool,
}

impl Receiver {
    /// For a function that is called on nothing, or on a value that nothing is known of.
    pub(crate) fn none(consumer: Text) -> Self {
        Receiver { type_name: Text::EMPTY, type_file: None, consumer, class_side: false }
    }

    /// A value of the class.
    pub(crate) fn of(class: TypeRef, consumer: Text) -> Self {
        Receiver { type_name: class.name, type_file: Some(class.file), consumer, class_side: false }
    }

    /// Its class, where the file that declares it is known.
    pub(crate) fn class(self) -> Option<TypeRef> {
        Some(TypeRef { name: self.type_name, file: self.type_file? })
    }
}

impl From<Point> for Receiver {
    fn from(point: Point) -> Self {
        Receiver { type_name: point.type_name, type_file: point.type_file, consumer: point.consumer, class_side: point.class_side }
    }
}

/// The class that a type means (`typeRefFor`). It was found through the namespace around the reader where `by_owner` says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ResolvedType {
    pub class: TypeRef,
    pub by_owner: bool,
}

/// A class that another one holds, and the path of that one (`nestedTypeRef`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct NestedType {
    pub class: TypeRef,
    pub scope: Text,
}

/// The class at the place `k` of a path that begins with a package (`packagePathOwner`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PathOwner {
    pub k: usize,
    pub file: FileId,
    /// The path is written from a package that is not stated in it.
    pub relative: bool,
}

/// What a rule for namespaces reads of a call (`NamespaceCall`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct NamespaceCall {
    pub line: u32,
    pub arg_count: Option<u32>,
    pub approximate: bool,
}

impl NamespaceCall {
    pub(crate) fn of(site: Site) -> Self {
        let Site { line, call, .. } = site;
        NamespaceCall { line, arg_count: call.arg_count.map(Num::get), approximate: call.arg_count_approximate.is_some() }
    }
}

/// What an alias stood for on the way to its type (`via` of `dealias`), for who has to read the text itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Via {
    pub file: Option<FileId>,
    pub written: Option<Text>,
    /// The aliases that were passed; none where nobody wants them.
    pub steps: Option<Vec<Text>>,
}

/// The imported function that a local is made with, and the source it is imported from (`localFactoryBinding`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FactoryBinding {
    pub factory: Text,
    pub source: Text,
}

/// The class that a call by its bare name builds (`bareConstructedClass`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct BareClass {
    pub file: FileId,
    pub class: Id<ClassInfo>,
    pub is_abstract: bool,
}

/// A name that a file in the scope of the reader binds outside of every function (`inScopeModuleBindings`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct InScopeBinding {
    pub holder: FileId,
    pub binding: Id<ModuleBindingInfo>,
}

/// A part that the project adds to a type of a library (`libraryTypeParts`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TypePart {
    pub file: FileId,
    pub class: Id<ClassInfo>,
    pub methods: Box<[Id<FunctionInfo>]>,
}

/// A definition as the choice between overloads reads it (`FitDef`). Its place in the group is its identity. The hook
/// `mayRun` is not here: only the value flow gives it.
#[derive(Clone, Debug)]
pub(crate) struct FitDef<'m> {
    pub line: u32,
    pub params: Vec<&'m ParamInfo>,
    pub variadic: bool,
    pub min: Option<u32>,
    pub max: Option<u32>,
}
