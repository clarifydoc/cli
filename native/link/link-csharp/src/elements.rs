use link_shared::written::generic_parts;
use std::borrow::Cow;

/// What an operator of a collection hands the function that it is given: `IEnumerable<Club>` a `Club`. Nothing for a dictionary,
/// whose pair is no argument of its own.
// port: src/extractors/plugins/csharp/element-types.ts#csharpHandedArguments@ee61ddad1e3c
pub(crate) fn handed_arguments(written: &str) -> Option<Vec<Cow<'_, str>>> {
    let (name, arguments) = generic_parts(written)?;
    let is_collection = matches!(
        name,
        "[]" | "List"
            | "IList"
            | "IEnumerable"
            | "ICollection"
            | "IReadOnlyList"
            | "IReadOnlyCollection"
            | "HashSet"
            | "ISet"
            | "IReadOnlySet"
            | "Queue"
            | "Stack"
            | "Collection"
            | "ObservableCollection"
            | "IQueryable"
            | "IOrderedEnumerable"
            | "IOrderedQueryable"
            | "ImmutableList"
            | "ImmutableArray"
            | "ImmutableHashSet"
            | "SortedSet"
            | "LinkedList"
            | "IAsyncEnumerable"
            | "ReadOnlyCollection"
            | "ConcurrentBag"
            | "ConcurrentQueue"
            | "ConcurrentStack"
            | "Span"
            | "ReadOnlySpan"
            | "Memory"
            | "ReadOnlyMemory"
    );
    match arguments[..] {
        [element] if is_collection && !element.is_empty() => Some(vec![Cow::Borrowed(element)]),
        _ => None,
    }
}
