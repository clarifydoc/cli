//! What the generated files are written in: each form of type is a macro, and a generated file only lists the types.
//!
//! The first item, `[S: HasModel] S`, is the store the types refer into: any that holds a [`Model`](crate::Model) for
//! those of this crate; `[] Output` for those of a crate with a store of its own.

/// Objects with a fixed set of fields.
///
/// - `only`: a text the field always holds. It must be there, is written, and takes no room.
/// - `required`: a field that is always written. When it is not there, it holds what its type has for nothing; in a
///   recording that is an error.
/// - `optional`: `None` when it is not there. A field that can also be `null` is `Some(None)` then.
/// - `rare(Rare)`: optional too, kept outside the record (`rare.rs`) and read through a function of its name.
/// - `memory`: what only a run knows. `None` in a record that was read, and not written, but where a run is read back or
///   written down ([`recording`](crate::recording)); in any other JSON it is a field the types do not state.
#[macro_export]
macro_rules! records {
    ($bounds:tt $store:ident; $($name:ident $fields:tt)*) => {$( $crate::record! { $bounds $store; $name $fields } )*};
}

#[doc(hidden)]
#[macro_export]
macro_rules! record {
    ([$($bounds:tt)*] $store:ident; $name:ident {
        $(only { $($only:literal: $text:literal,)* })?
        $(required { $($r:ident: $rt:ty = $rn:literal,)* })?
        $(optional { $($o:ident: $ot:ty = $on:literal,)* })?
        $(rare($rare:ty) { $($h:ident: $ht:ty = $hn:literal,)* })?
        $(memory { $($m:ident: $mt:ty = $mn:literal,)* })?
    }) => {
        #[derive(Clone, Copy, Debug)]
        pub struct $name {
            $($(pub $r: $rt,)*)?
            $($(pub $o: Option<$ot>,)*)?
            $(pub(crate) rare: $rare,)?
            $($(pub $m: Option<$mt>,)*)?
        }

        impl $name {
            /// Its fields as JSON names them, but for those only a run knows.
            pub const FIELDS: &'static [&'static str] = &[$($($only,)*)? $($($rn,)*)? $($($on,)*)? $($($hn,)*)?];
        }

        const _: () = {
            $(
                #[allow(non_camel_case_types)]
                enum RareField { $($h,)* }

                const RARE_SIZES: &[usize] = &[$(<$ht as $crate::Slot>::WORDS,)*];

                impl $name {
                    $(pub fn $h<S: $crate::HasModel>(&self, store: &S) -> Option<$ht> {
                        store.model().rare.get(self.rare, RareField::$h as usize, RARE_SIZES)
                    })*
                }
            )?

            // A record of a union can hold nothing but the text that tells it apart.
            #[allow(unused_variables)]
            impl<$($bounds)*> $crate::Value<$store> for $name {
                fn read(r: &mut $crate::Reader, store: &mut $store) -> $crate::Read<Self> {
                    $($(let mut $r = None;)*)?
                    $($(let mut $o = None;)*)?
                    $($(let mut $h = None;)*)?
                    $($(let mut $m = None;)*)?
                    const ONLY: &[&str] = &[$($($only,)*)?];
                    #[allow(unused_mut)]
                    let mut there = [false; ONLY.len()];
                    r.record(stringify!($name), &mut |r, field| {
                        match field {
                            $($($only => {
                                r.only($text)?;
                                ONLY.iter().zip(&mut there).filter(|(name, _)| **name == field).for_each(|(_, there)| *there = true);
                            })*)?
                            $($($rn => $r = Some(<$rt as $crate::Value<$store>>::read(r, store)?),)*)?
                            $($($on => $o = Some(<$ot as $crate::Value<$store>>::read(r, store)?),)*)?
                            $($($hn => $h = Some(<$ht as $crate::Value<$store>>::read(r, store)?),)*)?
                            $($($mn if r.recorded => $m = Some(<$mt as $crate::Value<$store>>::read(r, store)?),)*)?
                            _ => return Ok(false),
                        }
                        Ok(true)
                    })?;
                    if let Some(at) = there.iter().position(|there| !there) {
                        return Err(r.not_there(stringify!($name), ONLY[at]));
                    }
                    $(
                        let mut row = $crate::RareRow::default();
                        $(row.set(RareField::$h as usize, $h);)*
                    )?
                    Ok($name {
                        $($($r: match $r {
                            Some(value) => value,
                            None => r.absent::<$store, $rt>(stringify!($name), $rn)?,
                        },)*)?
                        $($($o,)*)?
                        $(rare: <$rare>::of(row, store),)?
                        $($($m,)*)?
                    })
                }

                fn write(&self, w: &mut $crate::Writer, store: &$store) {
                    w.open($crate::Kind::Object);
                    $($(
                        w.key($only);
                        w.text($text);
                    )*)?
                    $($(
                        w.key($rn);
                        $crate::Value::<$store>::write(&self.$r, w, store);
                    )*)?
                    $($(
                        if let Some(value) = &self.$o {
                            w.key($on);
                            $crate::Value::<$store>::write(value, w, store);
                        }
                    )*)?
                    $($(
                        if let Some(value) = &self.$h(store) {
                            w.key($hn);
                            $crate::Value::<$store>::write(value, w, store);
                        }
                    )*)?
                    $($(
                        if let Some(value) = self.$m.as_ref().filter(|_| w.recorded) {
                            w.key($mn);
                            $crate::Value::<$store>::write(value, w, store);
                        }
                    )*)?
                    w.close($crate::Kind::Object);
                }
            }
        };
    };
}

/// Unions of texts, numbers and `true`: one byte each.
#[macro_export]
macro_rules! literals {
    ($($name:ident { $($variant:ident = $kind:ident($value:literal),)* })*) => {$(
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        #[repr(u8)]
        pub enum $name { $($variant,)* }

        const _: () = {
            const LITERALS: &[$crate::Literal] = &[$($crate::Literal::$kind($value),)*];

            impl $name {
                pub const ALL: &'static [$name] = &[$($name::$variant,)*];

                pub fn literal(self) -> $crate::Literal {
                    LITERALS[self as usize]
                }
            }

            impl<S> $crate::Value<S> for $name {
                fn read(r: &mut $crate::Reader, _: &mut S) -> $crate::Read<Self> {
                    $crate::read_literal(r, LITERALS).map(|at| $name::ALL[at])
                }
                fn write(&self, w: &mut $crate::Writer, _: &S) {
                    $crate::write_literal(w, self.literal());
                }
            }

            impl<S> $crate::Key<S> for $name {
                fn read(key: &str, _: &mut S) -> Option<Self> {
                    LITERALS.iter().position(|l| matches!(l, $crate::Literal::Text(text) if *text == key)).map(|at| $name::ALL[at])
                }
                fn text(self, _: &S) -> &str {
                    match self.literal() {
                        $crate::Literal::Text(text) => text,
                        _ => "",
                    }
                }
            }

            impl $crate::Slot for $name {
                const WORDS: usize = 1;
                fn put(self, words: &mut Vec<u32>) {
                    words.push(self as u32);
                }
                fn take(words: &[u32]) -> Self {
                    $name::ALL[words[0] as usize]
                }
            }
        };
    )*};
}

/// Unions of texts where some are open: `dispatch:${string}` is `DispatchOf` with what follows the colon.
#[macro_export]
macro_rules! open_literals {
    ($($name:ident { $($variant:ident = $text:literal,)* } open { $($open:ident = $start:literal,)* })*) => {$(
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum $name { $($variant,)* $($open($crate::Str),)* }

        impl<S: $crate::HasModel> $crate::Value<S> for $name {
            fn read(r: &mut $crate::Reader, store: &mut S) -> $crate::Read<Self> {
                let at = r.ahead();
                let text = r.text()?;
                match &*text {
                    $($text => return Ok($name::$variant),)*
                    _ => {}
                }
                $(if let Some(rest) = text.strip_prefix($start) {
                    return Ok($name::$open(store.model_mut().strings.intern(rest)));
                })*
                Err(at.unlisted())
            }
            fn write(&self, w: &mut $crate::Writer, store: &S) {
                match self {
                    $($name::$variant => w.text($text),)*
                    $($name::$open(rest) => w.text(&[$start, store.model().strings.get(*rest)].concat()),)*
                }
            }
        }

        const _: () = {
            enum Variant { $($variant,)* $($open,)* }

            /// Which one it is, and what follows the start of an open one.
            impl $crate::Slot for $name {
                const WORDS: usize = 2;
                fn put(self, words: &mut Vec<u32>) {
                    match self {
                        $($name::$variant => words.extend([Variant::$variant as u32, 0]),)*
                        $($name::$open(rest) => {
                            words.push(Variant::$open as u32);
                            rest.put(words);
                        })*
                    }
                }
                fn take(words: &[u32]) -> Self {
                    match words[0] {
                        $(n if n == Variant::$variant as u32 => $name::$variant,)*
                        $(n if n == Variant::$open as u32 => $name::$open($crate::Slot::take(&words[1..])),)*
                        n => unreachable!("{} has no variant {n}", stringify!($name)),
                    }
                }
            }
        };
    )*};
}

/// Unions told apart by what kind of JSON value it is.
#[macro_export]
macro_rules! choices {
    ($bounds:tt $store:ident; $($name:ident $variants:tt)*) => {$( $crate::choice! { $bounds $store; $name $variants } )*};
}

#[doc(hidden)]
#[macro_export]
macro_rules! choice {
    ([$($bounds:tt)*] $store:ident; $name:ident { $($variant:ident($type:ty) = $kind:ident,)* }) => {
        $crate::union_of! { $name { $($variant($type),)* } }

        impl<$($bounds)*> $crate::Value<$store> for $name {
            fn read(r: &mut $crate::Reader, store: &mut $store) -> $crate::Read<Self> {
                match r.kind()? {
                    $($crate::Kind::$kind => $crate::Value::<$store>::read(r, store).map($name::$variant),)*
                    #[allow(unreachable_patterns)]
                    _ => Err(r.ahead().unlisted()),
                }
            }
            $crate::write_union! { $store; $($variant)* }
        }
    };
}

/// Unions of objects, told apart by the text of the field `by`, or, with `by field`, by a field only one of them has.
#[macro_export]
macro_rules! variants {
    ($bounds:tt $store:ident; $($name:ident by $by:tt $variants:tt)*) => {$( $crate::variant! { $bounds $store; $name by $by $variants } )*};
}

#[doc(hidden)]
#[macro_export]
macro_rules! variant {
    ([$($bounds:tt)*] $store:ident; $name:ident by field { $($variant:ident($type:ty) = $field:literal,)* }) => {
        $crate::union_of! { $name { $($variant($crate::Id<$type>),)* } }

        impl<$($bounds)*> $crate::Value<$store> for $name {
            fn read(r: &mut $crate::Reader, store: &mut $store) -> $crate::Read<Self> {
                const FIELDS: &[&str] = &[$($field,)*];
                let found = r.ahead_field(FIELDS)?.map(|at| FIELDS[at]);
                match found {
                    $(Some($field) => $crate::Value::<$store>::read(r, store).map($name::$variant),)*
                    _ => Err(r.ahead().unlisted()),
                }
            }
            $crate::write_union! { $store; $($variant)* }
        }
    };
    ([$($bounds:tt)*] $store:ident; $name:ident by $by:literal { $($variant:ident($type:ty) = $($text:literal)|+,)* }) => {
        $crate::union_of! { $name { $($variant($crate::Id<$type>),)* } }

        impl<$($bounds)*> $crate::Value<$store> for $name {
            fn read(r: &mut $crate::Reader, store: &mut $store) -> $crate::Read<Self> {
                match r.ahead_text($by)?.as_deref() {
                    $(Some($($text)|+) => $crate::Value::<$store>::read(r, store).map($name::$variant),)*
                    _ => Err(r.ahead().unlisted()),
                }
            }
            $crate::write_union! { $store; $($variant)* }
        }
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! union_of {
    ($name:ident { $($variant:ident($type:ty),)* }) => {
        #[derive(Clone, Copy, Debug)]
        pub enum $name { $($variant($type),)* }

        const _: () = {
            enum Variant { $($variant,)* }

            /// Which one it is, and its value.
            impl $crate::Slot for $name {
                const WORDS: usize = 1 + $crate::widest(&[$(<$type as $crate::Slot>::WORDS,)*]);
                fn put(self, words: &mut Vec<u32>) {
                    let end = words.len() + Self::WORDS;
                    match self {
                        $($name::$variant(value) => {
                            words.push(Variant::$variant as u32);
                            value.put(words);
                        })*
                    }
                    words.resize(end, 0);
                }
                fn take(words: &[u32]) -> Self {
                    match words[0] {
                        $(n if n == Variant::$variant as u32 => $name::$variant($crate::Slot::take(&words[1..])),)*
                        n => unreachable!("{} has no variant {n}", stringify!($name)),
                    }
                }
            }
        };
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! write_union {
    ($store:ident; $($variant:ident)*) => {
        fn write(&self, w: &mut $crate::Writer, store: &$store) {
            match self {
                $(Self::$variant(value) => $crate::Value::<$store>::write(value, w, store),)*
            }
        }
    };
}

/// Lists with a type for each place: rows packed to save the names of their fields. A problem names the place as the type
/// labels it.
#[macro_export]
macro_rules! tuples {
    ($bounds:tt $store:ident; $($name:ident $items:tt)*) => {$( $crate::tuple! { $bounds $store; $name $items } )*};
}

#[doc(hidden)]
#[macro_export]
macro_rules! tuple {
    ([$($bounds:tt)*] $store:ident; $name:ident {
        required { $($r:ident: $rt:ty = $rn:literal,)* }
        $(optional { $($o:ident: $ot:ty = $on:literal,)* })?
        $(rest { $rest:ident: $item:ty = $rest_n:literal, })?
    }) => {
        #[derive(Clone, Copy, Debug)]
        pub struct $name {
            $(pub $r: $rt,)*
            $($(pub $o: Option<$ot>,)*)?
            $(pub $rest: $crate::List<$item>,)?
        }

        impl<$($bounds)*> $crate::Value<$store> for $name {
            fn read(r: &mut $crate::Reader, store: &mut $store) -> $crate::Read<Self> {
                const NAME: &str = stringify!($name);
                r.open($crate::Kind::List)?;
                let mut more = true;
                $(
                    more = more && r.more($crate::Kind::List)?;
                    if !more {
                        return Err(r.problem("a list that ends before this item").within(NAME, Some($rn)));
                    }
                    let $r = $crate::Value::<$store>::read(r, store).map_err(|p| p.within(NAME, Some($rn)))?;
                )*
                $($(
                    more = more && r.more($crate::Kind::List)?;
                    let $o: Option<$ot> = if more { $crate::Value::<$store>::read(r, store).map_err(|p| p.within(NAME, Some($on)))? } else { None };
                )*)?
                $(
                    let mut items: Vec<$item> = Vec::new();
                    while more && r.more($crate::Kind::List)? {
                        items.push($crate::Value::<$store>::read(r, store).map_err(|p| p.within(NAME, Some($rest_n)))?);
                    }
                    more = false;
                    let $rest = <$item as $crate::Stored<$store>>::arena_mut(store).add(items);
                )?
                if more && r.more($crate::Kind::List)? {
                    return Err(r.problem("a list with more items than its type has").within(NAME, None));
                }
                Ok($name { $($r,)* $($($o,)*)? $($rest,)? })
            }

            fn write(&self, w: &mut $crate::Writer, store: &$store) {
                w.open($crate::Kind::List);
                $(
                    w.item();
                    $crate::Value::<$store>::write(&self.$r, w, store);
                )*
                $(
                    // One that is not there but has one after it is `null`, as JavaScript writes it.
                    let mut left = [$(self.$o.is_some(),)*].iter().rposition(|given| *given).map_or(0, |last| last + 1);
                    $(
                        if left > 0 {
                            left -= 1;
                            w.item();
                            $crate::Value::<$store>::write(&self.$o, w, store);
                        }
                    )*
                )?
                $(
                    for item in self.$rest.of(store) {
                        w.item();
                        $crate::Value::<$store>::write(item, w, store);
                    }
                )?
                w.close($crate::Kind::List);
            }
        }
    };
}

/// The arena of each type that lies in a list, a dictionary or a field of its own.
#[macro_export]
macro_rules! arenas {
    ($bounds:tt $store:ident; $all:ident { $($arena:ident: $type:ty,)* }) => {
        #[derive(Default)]
        pub struct $all { $($arena: $crate::Arena<$type>,)* }

        impl $all {
            pub fn shrink(&mut self) {
                $(self.$arena.shrink();)*
            }

            /// The records of each arena, and the bytes they take.
            pub fn sizes(&self) -> Vec<(&'static str, usize, usize)> {
                vec![$((stringify!($arena), self.$arena.len(), self.$arena.bytes()),)*]
            }
        }

        $($crate::stored! { $bounds $store; $all $arena $type })*
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! stored {
    ([$($bounds:tt)*] $store:ident; $all:ident $arena:ident $type:ty) => {
        impl<$($bounds)*> $crate::Stored<$store> for $type {
            fn arena(store: &$store) -> &$crate::Arena<Self> {
                &$crate::HasArenas::<$all>::arenas(store).$arena
            }
            fn arena_mut(store: &mut $store) -> &mut $crate::Arena<Self> {
                &mut $crate::HasArenas::<$all>::arenas_mut(store).$arena
            }
        }
    };
}
