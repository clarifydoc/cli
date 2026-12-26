//! How each kind of value is read from JSON and written back.

use crate::arena::{Dict, Entry, Id, List, Set, Stored};
use crate::js::compare;
use crate::ordered::Ordered;
use crate::read::{Kind, Read, Reader};
use crate::strings::Str;
use crate::write::Writer;
use crate::HasModel;
use std::cmp::Ordering;
use std::hash::Hash;
use std::num::NonZeroU32;

/// A value of the model with a JSON form. `S` holds what the value refers to.
pub trait Value<S>: Sized {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self>;
    fn write(&self, w: &mut Writer, store: &S);
    /// What a required field holds when it is not there: the value of its type that says nothing, if it has one.
    fn missing() -> Option<Self> {
        None
    }
}

/// The key of a [`Dict`].
pub trait Key<S>: Copy + Eq + Hash {
    fn read(key: &str, store: &mut S) -> Option<Self>;
    fn text(self, store: &S) -> &str;
}

/// A whole number, one more than itself in memory, so that a number and none take four bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Num(NonZeroU32);

impl Num {
    const MOST: u32 = u32::MAX - 1;

    pub fn new(value: u32) -> Option<Num> {
        value.checked_add(1).and_then(NonZeroU32::new).map(Num)
    }

    pub fn get(self) -> u32 {
        self.0.get() - 1
    }
}

/// The value of a field that is `true` or not there.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct True;

/// A value no type describes, as JSON without spaces.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Opaque(pub Str);

/// A word, a number or `true`: one of the values of a union of literals.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Literal {
    Text(&'static str),
    Number(i32),
    Boolean(bool),
}

/// Reads one of `all`: its place in the list.
pub fn read_literal(r: &mut Reader, all: &[Literal]) -> Read<usize> {
    let at = r.ahead();
    let place = match r.kind()? {
        Kind::Text => {
            let text = r.text()?;
            all.iter().position(|l| matches!(l, Literal::Text(t) if *t == text))
        }
        Kind::Number => {
            let number = r.fraction()?;
            all.iter().position(|l| matches!(l, Literal::Number(n) if f64::from(*n) == number))
        }
        Kind::Boolean => {
            let boolean = r.boolean()?;
            all.iter().position(|l| matches!(l, Literal::Boolean(b) if *b == boolean))
        }
        Kind::Null | Kind::List | Kind::Object => None,
    };
    place.ok_or_else(|| at.unlisted())
}

pub fn write_literal(w: &mut Writer, literal: Literal) {
    match literal {
        Literal::Text(text) => w.text(text),
        Literal::Number(number) => w.whole(number.into()),
        Literal::Boolean(boolean) => w.boolean(boolean),
    }
}

impl<S: HasModel> Value<S> for Str {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        Ok(store.model_mut().strings.intern(&r.text()?))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        w.text(store.model().strings.get(*self));
    }
    fn missing() -> Option<Self> {
        Some(Str::EMPTY)
    }
}

impl<S: HasModel> Key<S> for Str {
    fn read(key: &str, store: &mut S) -> Option<Self> {
        Some(store.model_mut().strings.intern(key))
    }
    fn text(self, store: &S) -> &str {
        store.model().strings.get(self)
    }
}

impl<S> Value<S> for u32 {
    fn read(r: &mut Reader, _: &mut S) -> Read<Self> {
        Ok(r.whole(0, u32::MAX.into())? as u32)
    }
    fn write(&self, w: &mut Writer, _: &S) {
        w.whole((*self).into());
    }
    fn missing() -> Option<Self> {
        Some(0)
    }
}

impl<S> Value<S> for i32 {
    fn read(r: &mut Reader, _: &mut S) -> Read<Self> {
        Ok(r.whole(i32::MIN.into(), i32::MAX.into())? as i32)
    }
    fn write(&self, w: &mut Writer, _: &S) {
        w.whole((*self).into());
    }
    fn missing() -> Option<Self> {
        Some(0)
    }
}

impl<S> Value<S> for Num {
    fn read(r: &mut Reader, _: &mut S) -> Read<Self> {
        let value = r.whole(0, Num::MOST.into())? as u32;
        Num::new(value).ok_or_else(|| r.problem("a number past the largest"))
    }
    fn write(&self, w: &mut Writer, _: &S) {
        w.whole(self.get().into());
    }
}

impl<S> Value<S> for f64 {
    fn read(r: &mut Reader, _: &mut S) -> Read<Self> {
        r.fraction()
    }
    fn write(&self, w: &mut Writer, _: &S) {
        w.fraction(*self);
    }
    fn missing() -> Option<Self> {
        Some(0.0)
    }
}

impl<S> Value<S> for bool {
    fn read(r: &mut Reader, _: &mut S) -> Read<Self> {
        r.boolean()
    }
    fn write(&self, w: &mut Writer, _: &S) {
        w.boolean(*self);
    }
    fn missing() -> Option<Self> {
        Some(false)
    }
}

impl<S> Value<S> for True {
    fn read(r: &mut Reader, _: &mut S) -> Read<Self> {
        read_literal(r, &[Literal::Boolean(true)]).map(|_| True)
    }
    fn write(&self, w: &mut Writer, _: &S) {
        w.boolean(true);
    }
}

impl<S: HasModel> Value<S> for Opaque {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        let mut json = Writer::default();
        r.copy(&mut json)?;
        Ok(Opaque(store.model_mut().strings.intern(&json.finish())))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        w.json(store.model().strings.get(self.0));
    }
}

/// `null`, or the value.
impl<S, T: Value<S>> Value<S> for Option<T> {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        if r.kind()? == Kind::Null {
            r.null()?;
            return Ok(None);
        }
        T::read(r, store).map(Some)
    }
    fn write(&self, w: &mut Writer, store: &S) {
        match self {
            Some(value) => value.write(w, store),
            None => w.null(),
        }
    }
    fn missing() -> Option<Self> {
        Some(None)
    }
}

impl<S, T: Value<S> + Stored<S>> Value<S> for Id<T> {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        let value = T::read(r, store)?;
        Ok(T::arena_mut(store).push(value))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        self.of(store).write(w, store);
    }
}

impl<S, T: Value<S> + Stored<S>> Value<S> for List<T> {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        r.open(Kind::List)?;
        let mut items = Vec::new();
        while r.more(Kind::List)? {
            items.push(T::read(r, store)?);
        }
        Ok(T::arena_mut(store).add(items))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        w.open(Kind::List);
        for item in self.of(store) {
            w.item();
            item.write(w, store);
        }
        w.close(Kind::List);
    }
    fn missing() -> Option<Self> {
        Some(List::EMPTY)
    }
}

impl<S, T: Value<S> + Key<S> + Stored<S>> Value<S> for Set<T> {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        r.open(Kind::List)?;
        let mut items: Vec<T> = Vec::new();
        while r.more(Kind::List)? {
            let at = r.ahead();
            let item: T = Value::<S>::read(r, store)?;
            if items.last().is_some_and(|last| compare(last.text(store), item.text(store)) != Ordering::Less) {
                return Err(at.problem("a text of a set that does not come after the one before it"));
            }
            items.push(item);
        }
        Ok(Set(T::arena_mut(store).add(items)))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        self.0.write(w, store);
    }
    fn missing() -> Option<Self> {
        Some(Set::EMPTY)
    }
}

impl<S, K: Key<S>, V: Value<S>> Value<S> for Dict<V, K>
where
    Entry<K, V>: Stored<S>,
{
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        r.open(Kind::Object)?;
        let mut rows = Ordered::<K, V>::default();
        while r.more(Kind::Object)? {
            let key = r.key()?;
            let key = K::read(&key, store).ok_or_else(|| r.problem(format!("the key {key:?}, which its type does not list")))?;
            rows.set(key, V::read(r, store)?);
        }
        let rows = rows.into_object_rows(|key| key.text(store)).into_iter().map(|(key, value)| Entry { key, value }).collect();
        Ok(Dict(Entry::arena_mut(store).add(rows)))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        w.open(Kind::Object);
        for row in self.rows(store) {
            w.key(row.key.text(store));
            row.value.write(w, store);
        }
        w.close(Kind::Object);
    }
    fn missing() -> Option<Self> {
        Some(Dict::EMPTY)
    }
}
