//! One large array per type of record, and what refers into it: a record by its number, a list by its start and length.

use crate::js::compare;
use crate::strings::Str;
use crate::values::Key;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::marker::PhantomData;
use std::num::NonZeroU32;

/// The records of one type, one after the other.
pub struct Arena<T>(Vec<T>);

impl<T> Default for Arena<T> {
    fn default() -> Self {
        Arena(Vec::new())
    }
}

impl<T> Arena<T> {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn push(&mut self, value: T) -> Id<T> {
        self.0.push(value);
        Id::numbered(self.0.len())
    }

    /// Adds the items of one list.
    pub fn add(&mut self, items: Vec<T>) -> List<T> {
        if items.is_empty() {
            return List::EMPTY;
        }
        let first = Id::numbered(self.0.len() + 1);
        let len = u32::try_from(items.len()).expect("a list is shorter than 2^32");
        self.0.extend(items);
        Id::<T>::numbered(self.0.len());
        List { first, len }
    }

    /// Gives back the memory kept for growing.
    pub fn shrink(&mut self) {
        self.0.shrink_to_fit();
    }

    /// The bytes of the records, without the room kept for more.
    pub fn bytes(&self) -> usize {
        self.0.len() * size_of::<T>()
    }
}

/// What holds the arena a `T` lies in: a [`Model`](crate::Model), or a store with one in it.
pub trait Stored<S>: Sized {
    fn arena(store: &S) -> &Arena<Self>;
    fn arena_mut(store: &mut S) -> &mut Arena<Self>;
}

/// A record of an arena.
pub struct Id<T> {
    number: NonZeroU32,
    of: PhantomData<fn() -> T>,
}

impl<T> Id<T> {
    /// The record at a place counted from 1.
    fn numbered(place: usize) -> Self {
        let number = u32::try_from(place).ok().and_then(NonZeroU32::new).expect("an arena holds less than 2^32 records");
        Id { number, of: PhantomData }
    }

    /// Its place in a table that has a row for each record.
    pub fn index(self) -> usize {
        self.number.get() as usize - 1
    }

    /// The number of a record of the store, which panics for a record that lies elsewhere.
    pub fn of_record<S>(store: &S, record: &T) -> Self
    where
        T: Stored<S>,
    {
        Id::numbered(T::arena(store).0.element_offset(record).expect("a record of the store") + 1)
    }

    pub(crate) fn number(self) -> u32 {
        self.number.get()
    }

    pub(crate) fn from_number(number: u32) -> Self {
        Id::numbered(number as usize)
    }

    pub fn of<S>(self, store: &S) -> &T
    where
        T: Stored<S>,
    {
        &T::arena(store).0[self.number.get() as usize - 1]
    }

    pub fn of_mut<S>(self, store: &mut S) -> &mut T
    where
        T: Stored<S>,
    {
        &mut T::arena_mut(store).0[self.number.get() as usize - 1]
    }
}

/// Items that lie one after the other in an arena.
pub struct List<T> {
    first: Id<T>,
    len: u32,
}

impl<T> List<T> {
    pub const EMPTY: List<T> = List { first: Id { number: NonZeroU32::MIN, of: PhantomData }, len: 0 };

    pub fn len(self) -> usize {
        self.len as usize
    }

    pub fn is_empty(self) -> bool {
        self.len == 0
    }

    pub(crate) fn parts(self) -> [u32; 2] {
        [self.first.number(), self.len]
    }

    pub(crate) fn from_parts([first, len]: [u32; 2]) -> Self {
        List { first: Id::from_number(first), len }
    }

    pub fn of<S>(self, store: &S) -> &[T]
    where
        T: Stored<S>,
    {
        if self.len == 0 {
            return &[];
        }
        let start = self.first.number() as usize - 1;
        &T::arena(store).0[start..start + self.len as usize]
    }

    /// The numbers of the items, for what refers to one of them.
    pub fn ids(self) -> impl Iterator<Item = Id<T>> {
        (0..self.len).map(move |n| Id::from_number(self.first.number() + n))
    }

    /// The number of the item at a place, if there is one.
    pub fn id(self, at: u32) -> Option<Id<T>> {
        (at < self.len).then(|| Id::from_number(self.first.number() + at))
    }

    /// The place of an item, the other way round: `None` for a record of another list.
    pub fn place_of(self, id: Id<T>) -> Option<u32> {
        id.number().checked_sub(self.first.number()).filter(|at| *at < self.len)
    }
}

/// The texts of a JavaScript `Set`, each once, in the order `sort` gives them there.
pub struct Set<T>(pub List<T>);

impl<T> Set<T> {
    pub const EMPTY: Set<T> = Set(List::EMPTY);

    pub fn has<S>(self, store: &S, item: T) -> bool
    where
        T: Key<S> + Stored<S>,
    {
        self.0.of(store).binary_search_by(|one| compare(one.text(store), item.text(store))).is_ok()
    }
}

/// An object whose keys are data, in the order JavaScript lists them.
pub struct Dict<V, K = Str>(pub List<Entry<K, V>>);

impl<V, K> Dict<V, K> {
    pub const EMPTY: Dict<V, K> = Dict(List::EMPTY);

    pub fn len(self) -> usize {
        self.0.len()
    }

    pub fn is_empty(self) -> bool {
        self.0.is_empty()
    }

    pub fn rows<S>(self, store: &S) -> &[Entry<K, V>]
    where
        Entry<K, V>: Stored<S>,
    {
        self.0.of(store)
    }

    /// The value of a key, by reading the rows: for one question to a small dictionary.
    pub fn get<'a, S>(self, store: &'a S, key: K) -> Option<&'a V>
    where
        K: PartialEq + 'a,
        Entry<K, V>: Stored<S>,
    {
        self.rows(store).iter().find(|row| row.key == key).map(|row| &row.value)
    }
}

/// A row of a [`Dict`].
#[derive(Clone, Copy, Debug)]
pub struct Entry<K, V> {
    pub key: K,
    pub value: V,
}

// Derived, these would ask the same of `T`, which lies elsewhere.
/// A list that the facts leave out reads as an empty one.
impl<T> Default for List<T> {
    fn default() -> Self {
        List::EMPTY
    }
}

impl<V, K> Default for Dict<V, K> {
    fn default() -> Self {
        Dict::EMPTY
    }
}

macro_rules! plain {
    ($($name:ident<$($p:ident),+> |$self:ident| $key:expr;)*) => {$(
        impl<$($p),+> Clone for $name<$($p),+> {
            fn clone(&self) -> Self {
                *self
            }
        }
        impl<$($p),+> Copy for $name<$($p),+> {}
        impl<$($p),+> PartialEq for $name<$($p),+> {
            fn eq(&self, other: &Self) -> bool {
                let of = |$self: &Self| $key;
                of(self) == of(other)
            }
        }
        impl<$($p),+> Eq for $name<$($p),+> {}
        impl<$($p),+> Hash for $name<$($p),+> {
            fn hash<H: Hasher>(&self, state: &mut H) {
                let $self = self;
                $key.hash(state);
            }
        }
        impl<$($p),+> fmt::Debug for $name<$($p),+> {
            fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
                let $self = self;
                write!(f, concat!(stringify!($name), "{:?}"), $key)
            }
        }
    )*};
}
plain! {
    Id<T> |id| id.number.get();
    List<T> |list| list.parts();
    Dict<V, K> |dict| dict.0.parts();
    Set<T> |set| set.0.parts();
}
