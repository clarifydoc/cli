//! The linker: which definition a call means. It names no language; what differs between languages it asks through the
//! [`link_api::Run`].
//!
//! One function here is one function of the TypeScript, under its name, and says which by a `// port:` mark. The tests in
//! it stand in the order of the TypeScript. What is not ported ends a question with a [`Stop`] and never with an answer.

#[macro_use]
mod context;
#[cfg_attr(not(test), expect(dead_code, reason = "the rules that ask it are not ported"))]
mod basics;
mod body;
#[cfg_attr(not(test), expect(dead_code, reason = "the rules that ask it are not ported"))]
mod calls;
mod catalogs;
mod classes;
mod contracts;
mod dump;
mod flow;
mod groups;
mod imports;
mod languages;
mod link;
mod lookup;
mod markers;
mod members;
mod name_set;
mod packages;
mod patches;
mod routes;
#[expect(dead_code, reason = "the rules are not ported")]
mod rules;
mod scopes;
mod shape;
mod tables;
#[expect(dead_code, reason = "the steps are not all written")]
mod tail;
#[cfg(test)]
mod tests;
mod type_files;
mod visible;

pub use calls::{link_files, Looped};
pub use calls::{AlsoAt, AlsoCall, Columns};
pub use calls::{AttributeWrite, CallAt, CallRef, Calls, ChainSite, Dropped, Made, Place, Site, TwinKey, TypeArguments, Usage, Usages};
pub use calls::{Entry, Fit, Initializer, Literals, Segment};
pub use catalogs::LineTwins;
pub(crate) use classes::MemberSide;
pub use context::{Caches, ClassIndex, Cx, ProjectWide, Res, Stop, Told};
pub use contracts::ArityTwins;
pub use dump::{answer, question, site, table_lines};
pub use dump::{Answer, Arg, Params, Question};
pub use link::{Link, LinkForm};
pub use packages::{ImportDirectory, OutsidePackages, PackageKeys};
pub use patches::with_patches;
pub use shape::{declared_leaf_names, family_holds_maps, DeclaredLeaves, MapFamilies};
pub use tables::*;
pub use tail::{link_tail, Step, Tail, LAST, TAIL_STEPS};
pub use tail::{pick_overloads, OverloadQuestions, RankedParams, Ties, VariadicTail};
pub use tail::{solve_value_flow, FlowHost, FlowLink, FlowQuestions, SolveOptions};
pub use tail::{CallSiteKey, HandedNeed, Instances, LinkId, LinkSet, Links, LoneBody, MethodRef, NeedSite};
