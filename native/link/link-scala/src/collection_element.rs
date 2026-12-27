use js_regex::js_regex;
use link_api::ElementUse;
use link_shared::collection_element_text;
use model::trim;
use std::borrow::Cow;

/// What a lambda or a generator over a value of the type is handed: `Club` of `List[Club]`, `Future[Club]` and `F[Club]`.
/// The holders that the shared reader does not know are read as a sequence. Nothing for a pair or a map.
// port: src/extractors/plugins/scala/collection-element.ts#scalaCollectionElement@cff5d275894e
pub(crate) fn collection_element<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    let t = trim(written);
    let holder = js_regex!(
        r"^(?:[a-z]\w*\s*\.\s*)*(?:Option|Some|Future|Try|F|IO|Task|ConnectionIO|IndexedSeq|LazyList|Iterator|NonEmptyList|Nel|Chain|Array|Buffer|ListBuffer|ArrayBuffer)\s*(?=\[)"
    );
    let Some(found) = holder.exec(t, 0) else { return collection_element_text(t) };
    let sequence = ["Seq", &t[found.end()..]].concat();
    collection_element_text(&sequence).map(|element| Cow::Owned(element.into_owned()))
}
