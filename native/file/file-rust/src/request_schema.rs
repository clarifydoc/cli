//! What the type of a handler's parameter says of the request (`src/extractors/plugins/rust/request-schema.ts`).

/// What a parameter gets, and through which type.
#[expect(dead_code, reason = "the routes are not read yet")]
pub struct Extracted<'t> {
    /// `body`, `query`, `route`, … None: the type does not say it.
    pub binding: Option<&'static str>,
    /// The type of the value itself.
    pub inner: &'t str,
    /// The type that lets in only who may call the route.
    pub guard: Option<&'t str>,
}

/// What the type of a parameter says. `Option<Json<Club>>` and `Result<Json<Club>, Error>` say what `Json<Club>` does.
#[expect(dead_code, reason = "the routes are not read yet")]
pub fn extracted(of: &str) -> Extracted<'_> {
    Extracted { binding: None, inner: of, guard: None }
}
