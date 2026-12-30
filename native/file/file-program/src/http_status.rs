//! The codes of the answers that HTTP knows, by the names that frameworks give them.

use js_regex::js_regex;
use model::{is_space, trim};

/// `201`, `http.StatusCreated`, `:created`, `Response::HTTP_CREATED`.
///
// port: src/extractors/plugins/shared/http-status.ts#statusCode@6a2bd1f5f261
// port: src/extractors/plugins/shared/http-status.ts#BY_NAME@5d0af81f65a2
pub fn status_code(text: &str) -> Option<u32> {
    let text = trim(text);
    if text.len() == 3 && text.bytes().all(|byte| byte.is_ascii_digit()) {
        return text.parse().ok();
    }
    let name = js_regex!(r"^.*(?:\.|::)").exec(text, 0).map_or(text, |before| &text[before.end()..]);
    let name = name.strip_prefix(':').unwrap_or(name);
    let name = name.strip_prefix("Status").or(name.strip_prefix("HTTP_")).unwrap_or(name);
    let name = name.replace(|char| char == '_' || is_space(char), "").to_lowercase();
    Some(match &*name {
        "continue" => 100,
        "ok" => 200,
        "created" => 201,
        "accepted" => 202,
        "nonauthoritativeinfo" | "nonauthoritativeinformation" => 203,
        "nocontent" => 204,
        "resetcontent" => 205,
        "partialcontent" => 206,
        "movedpermanently" => 301,
        "found" => 302,
        "seeother" => 303,
        "notmodified" => 304,
        "temporaryredirect" => 307,
        "permanentredirect" => 308,
        "badrequest" => 400,
        "unauthorized" => 401,
        "paymentrequired" => 402,
        "forbidden" => 403,
        "notfound" => 404,
        "methodnotallowed" => 405,
        "notacceptable" => 406,
        "conflict" => 409,
        "gone" => 410,
        "preconditionfailed" => 412,
        "requestentitytoolarge" | "payloadtoolarge" => 413,
        "unsupportedmediatype" => 415,
        "unprocessableentity" | "unprocessablecontent" => 422,
        "locked" => 423,
        "toomanyrequests" => 429,
        "internalservererror" => 500,
        "notimplemented" => 501,
        "badgateway" => 502,
        "serviceunavailable" => 503,
        "gatewaytimeout" => 504,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_has_a_code() {
        let told = [" 201 ", "http.StatusNotFound", ":created", "Response::HTTP_NO_CONTENT", "HttpStatus.CREATED", "status", "2011", ""];
        assert_eq!(told.map(status_code), [Some(201), Some(404), Some(201), Some(204), Some(201), None, None, None]);
    }
}
