use link_api::Run;
use link_shared::written::after_last;
use model::{FileId, FunctionInfo};

/// The classes of an application, which a server outside of the project asks a function for (`gunicorn club:create_app()`).
/// `App` alone says too little.
const APPLICATIONS: [&str; 5] = ["Flask", "FastAPI", "Quart", "Sanic", "FlaskApp"];

/// Whether the function makes the application: then the process that serves it is the caller.
// port: src/extractors/plugins/python/keep-uncalled-routes.ts#pythonKeepUncalledRoutes@de6e734ba99d
pub(crate) fn keep_uncalled_routes(function: &FunctionInfo, _file: FileId, run: &Run) -> bool {
    function.calls.of(run.model()).iter().any(|call| {
        let name = run.text(call.name);
        name == "connexion.App" || APPLICATIONS.contains(&after_last(name, "."))
    })
}
