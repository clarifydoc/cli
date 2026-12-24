//! Call names (`src/extractors/plugins/shared/antlr-calls.ts` `patternCallName`): a callee read as steps, named as
//! the regex call scan names it.

#[derive(Clone)]
pub struct Id {
    pub name: String,
    pub line: u32,
    pub col: u32,
}

#[derive(Clone)]
pub enum Seg {
    Id(Id),
    Call,
    Other,
}

/// A call as the reader names it (`PatternCallName`, `src/extractors/plugins/shared/antlr-calls.ts`).
#[derive(Clone, Default)]
pub struct Named {
    pub name: String,
    pub leaf: String,
    pub line: u32,
    pub col: u32,
    pub cut: bool,
    pub receiver_type: Option<String>,
    pub keep_noise: bool,
    pub fallback: Option<String>,
    pub fallback_receiver_type: Option<String>,
    pub fallback_trait: Option<String>,
    pub nearer: Option<Nearer>,
}

/// What the nearest of several bindings of a receiver's name states (`NearerReceiver`, `src/types/language-plugin.ts`).
/// One that states nothing is still a binding: written as `{}`.
#[derive(Clone, Default)]
pub struct Nearer {
    pub type_name: Option<String>,
    pub from: Option<String>,
    /// The line of the call a closure is handed to, which argument it is, and which of its parameters the name is.
    pub handed: Option<(u32, usize, usize)>,
    pub element: bool,
    pub dereferenced: bool,
    pub awaited: bool,
    pub member: bool,
}

pub fn ids_of(segs: &[Seg]) -> Option<Vec<&Id>> {
    segs.iter().map(|s| if let Seg::Id(i) = s { Some(i) } else { None }).collect()
}

pub fn pattern_call_name(segs: &[Seg], depth: usize) -> Option<Named> {
    let Some(Seg::Id(last)) = segs.last() else { return None };
    if let Some(ids) = ids_of(segs) {
        let from = if ids.len() >= 2 { ids[ids.len() - 2] } else { last };
        let name = if ids.len() >= 2 { format!("{}.{}", from.name, last.name) } else { last.name.clone() };
        return Some(Named { name, leaf: last.name.clone(), line: from.line, col: from.col, ..Default::default() });
    }
    if depth == 0 {
        return None;
    }
    let head_len = segs.iter().position(|s| !matches!(s, Seg::Id(_))).unwrap_or(segs.len());
    if !(1..=2).contains(&head_len) {
        return None;
    }
    let head: Vec<&Id> = segs[..head_len].iter().filter_map(|s| if let Seg::Id(i) = s { Some(i) } else { None }).collect();
    let steps = &segs[head_len..segs.len() - 1];
    let shaped = steps.len() % 2 == 1
        && steps.iter().enumerate().all(|(k, s)| if k % 2 == 0 { matches!(s, Seg::Call) } else { matches!(s, Seg::Id(_)) });
    let calls = steps.len().div_ceil(2);
    if !shaped || calls > depth {
        return None;
    }
    let mut names = vec![head.iter().map(|h| h.name.as_str()).collect::<Vec<_>>().join(".")];
    for s in steps {
        if let Seg::Id(i) = s {
            names.push(i.name.clone());
        }
    }
    let name = format!("{}.{}", names.iter().map(|n| format!("{n}()")).collect::<Vec<_>>().join("."), last.name);
    Some(Named { name, leaf: last.name.clone(), line: head[0].line, col: head[0].col, ..Default::default() })
}
