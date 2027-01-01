//! What the user of a page of HTML can do: its forms, its controls, its links and what its attributes handle.

use std::borrow::Cow;

use js_regex::{dynamic, js_regex, units};
use model::{cut, cut_text, first_units, is_space, trim, trim_end};

use crate::element_requests::{handler_of, literal_path};
use crate::records::{ElementRequest, InteractiveElement};
use crate::template_tree::VOID_ELEMENTS;

/// The lines of a page without its comments and without what stands in its scripts and its styles.
// port: src/extractors/plugins/html/index.ts#maskMarkup@ddd6ff17d793
fn mask_markup<'m>(lines: &[&'m str]) -> Vec<Cow<'m, str>> {
    let mut in_comment = false;
    // The end of the script or the style that is open.
    let mut block = None;
    let mask = |given: &&'m str| {
        let mut line = Cow::Borrowed(*given);
        if let Some(close) = block {
            let Some(end) = find_lower(given, 0, close) else { return "".into() };
            line = (" ".repeat(units(&given[..end])) + &given[end..]).into();
            block = None;
        }
        if in_comment {
            let Some(end) = line.find("-->") else { return "".into() };
            line = cut(&line, end + 3..line.len());
            in_comment = false;
        }
        while let Some(open) = line.find("<!--") {
            let Some(end) = line[open + 4..].find("-->") else {
                line = cut(&line, 0..open);
                in_comment = true;
                break;
            };
            line = [&line[..open], &line[open + 4 + end + 3..]].concat().into();
        }
        let opened = js_regex!(r"<(script|style)\b[^>]*>", "i").exec(&*line, 0).map(|tag| (tag.end(), tag.get(1).is_some_and(|name| name.len() == 6)));
        if let Some((start, is_script)) = opened {
            let close = if is_script { "</script" } else { "</style" };
            line = match find_lower(&line, start, close) {
                Some(end) => [&line[..start], &line[end..]].concat().into(),
                None => {
                    block = Some(close);
                    cut(&line, 0..start)
                }
            };
        }
        line
    };
    lines.iter().map(mask).collect()
}

/// Where `what`, in small letters, stands in a text, however it is written there. JavaScript looks for it in the text in small
/// letters, in which `İ` is a unit longer.
fn find_lower(text: &str, from: usize, what: &str) -> Option<usize> {
    let mut starts = text[from..].match_indices(&what[..1]).map(|(at, _)| from + at);
    let found = starts.find(|at| text.as_bytes()[*at..].get(..what.len()).is_some_and(|part| part.eq_ignore_ascii_case(what.as_bytes())));
    if !text[..found.unwrap_or(text.len())].contains('İ') {
        return found;
    }
    let lower = text.to_lowercase();
    let from = first_units(&lower, units(&text[..from])).len();
    let at = from + lower[from..].find(what)?;
    Some(first_units(text, units(&lower[..at])).len())
}

/// The first attribute that handles an event.
struct Inline<'x> {
    event: String,
    handler: Option<&'x str>,
    /// What `on…` says. A directive says nothing here.
    text: &'x str,
}

// port: src/extractors/plugins/html/index.ts#inlineHandler@a1950354f00a
// port: src/extractors/plugins/html/index.ts#inlineHandlerText@7f2c2c9f1d96
// port: src/extractors/plugins/html/index.ts#HANDLER_RE@1d5164bb3226
// port: src/extractors/plugins/html/index.ts#DIRECTIVE_HANDLER_RE@6feacbc9b31b
fn inline_handler(attributes: &str) -> Option<Inline<'_>> {
    let handlers = js_regex!(r#"\bon([a-z]+)\s*=\s*"([^"]*)"|\bon([a-z]+)\s*=\s*'([^']*)'|(?:^|\s)on([a-z]+)\s*=\s*\{\s*([A-Za-z_$][\w$]*)\s*\}"#, "gi");
    let directives = js_regex!(
        r#"(?:^|\s)(?:@|x-on:|v-on:|(?:data-)?ng-)(click|dblclick|submit|change|input|keyup|keydown|keypress|focus|blur|mouseenter|mouseleave|mouseover|mouseout|mousedown|mouseup|scroll|select|reset|paste|drop|dragstart|dragend|touchstart|touchend)(?:\.[\w.-]+)?\s*=\s*(?:"([^"]*)"|'([^']*)')"#,
        "gi"
    );
    let event = |name: Option<&str>| format!("on{}", name.unwrap_or_default().to_lowercase());
    if let Some(found) = handlers.exec(attributes, 0) {
        let text = found.get(2).or(found.get(4)).or(found.get(6)).unwrap_or_default();
        return Some(Inline { event: event(found.get(1).or(found.get(3)).or(found.get(5))), handler: clean_handler(text), text });
    }
    let found = directives.exec(attributes, 0)?;
    Some(Inline { event: event(found.get(1)), handler: found.first_of(2..=3).and_then(clean_handler), text: "" })
}

/// The function that is called, or the one that is named.
// port: src/extractors/plugins/html/index.ts#cleanHandler@0a56d701e19f
fn clean_handler(text: &str) -> Option<&str> {
    let text = trim(text);
    js_regex!(r"([A-Za-z_$][\w$]*)\s*\(").first_group(text).or_else(|| js_regex!(r"^([A-Za-z_$][\w$.]*)$").first_group(text))
}

/// The value of an attribute whose name ends so.
// port: src/extractors/plugins/html/index.ts#attr@1205c4b0e4a0
fn attribute<'x>(attributes: &'x str, name: &str) -> Option<&'x str> {
    let pattern = dynamic(&[r"\b", name, r#"\s*=\s*"([^"]*)"|\b"#, name, r"\s*=\s*'([^']*)'"].concat(), "i").ok()?;
    pattern.exec(attributes, 0)?.first_of(1..=2)
}

/// The value of the attribute of this name: that of `data-href` is none of `href`.
// port: src/extractors/plugins/html/index.ts#exactAttr@0e5a3f1148a0
pub fn exact_attribute<'x>(attributes: &'x str, name: &str) -> Option<&'x str> {
    let pattern = dynamic(&[r"(?:^|\s)", name, r#"\s*=\s*(?:"([^"]*)"|'([^']*)')"#].concat(), "i").ok()?;
    pattern.exec(attributes, 0)?.first_of(1..=2)
}

/// The path in `@{/clubs/{id}(id=${club.id})}`.
// port: src/extractors/plugins/html/index.ts#thymeleafUrl@9d235644ea85
fn thymeleaf_path(value: &str) -> Option<&str> {
    let inner = js_regex!(r"^\s*@\{([\s\S]*)\}\s*$").first_group(value)?;
    let path = trim(inner.split('(').next().unwrap_or_default());
    (path.starts_with('/') && !path.contains(is_space)).then_some(path)
}

/// Whether a path is that of a page or a file, which a link leads to.
// port: src/extractors/plugins/html/index.ts#STATIC_FILE@dd69eb5b1afa
fn is_static_file(path: &str) -> bool {
    js_regex!(r"\.(?:html?|css|js|mjs|map|png|jpe?g|gif|svg|webp|ico|pdf|txt|xml|json|woff2?|ttf|zip)$", "i").test(path)
}

struct Request {
    method: String,
    path: String,
}

/// What a form sends, or a control that says it itself.
// port: src/extractors/plugins/html/index.ts#formRequest@0f5a1c404f14
fn form_request(attributes: &str, action: &str, method: &str, otherwise: &str) -> Option<Request> {
    let of_template = || exact_attribute(attributes, &["th:", action].concat()).and_then(thymeleaf_path);
    let path = literal_path(exact_attribute(attributes, action).or_else(of_template)?)?;
    let method = exact_attribute(attributes, method).unwrap_or(otherwise).to_uppercase();
    (method != "DIALOG").then_some(Request { method, path })
}

/// The page of the application that a link leads to, if it is one that its server makes.
fn linked_page(address: &str) -> Option<Request> {
    let path = literal_path(address).filter(|path| !is_static_file(path))?;
    Some(Request { method: "GET".to_string(), path })
}

/// The form that is open, for the controls in it.
struct OpenForm {
    method: String,
    request: Option<Request>,
    own_view_post: bool,
}

/// Whether a form that names no address is sent to the page that it is on, and not by a script or a template.
// port: src/extractors/plugins/html/index.ts#postsToOwnView@f25942be12a8
fn posts_to_own_view(attributes: &str, method: &str) -> bool {
    let by_others = js_regex!(
        r"(?:^|\s)(?:(?:th:|asp-|v-bind:|:)action|asp-[\w-]+|hx-[\w-]+|wire:submit[^\s=]*|[@:]submit[^\s=]*|v-on:submit[^\s=]*|x-on:submit[^\s=]*)(?:\s*=|\s|$)",
        "i"
    );
    method == "POST" && exact_attribute(attributes, "action").is_none_or(str::is_empty) && !by_others.test(attributes)
}

/// The component that an element is: `x-data="clubForm"` of Alpine, `ng-controller="ClubController as club"` of AngularJS. One
/// that is written there has no name.
// port: src/extractors/plugins/html/index.ts#scopeOf@abaf7935af70
// port: src/extractors/plugins/html/index.ts#SCOPE_ATTR_RE@28fc88dd16e3
fn scope_of(attributes: &str) -> Option<&str> {
    let found = js_regex!(r#"(?:^|\s)(?:(x-data)|(?:data-)?(ng-controller))\s*=\s*(?:"([^"]*)"|'([^']*)')"#, "i").exec(attributes, 0)?;
    let value = trim(found.first_of(3..=4).unwrap_or_default());
    Some(js_regex!(r"^[A-Za-z_$][\w$]*").exec(value, 0).map_or("", |name| name.as_str()))
}

// port: src/extractors/plugins/html/index.ts#SCOPE_HINT@bcd344986a0d
fn may_have_scope(text: &str) -> bool {
    js_regex!(r"x-data|ng-controller", "i").test(text)
}

/// An element that is open and is a component.
struct Scope {
    tag: String,
    /// How many of the same tag are open in it.
    depth: usize,
    name: String,
}

/// What a script can find an element by: `button#save.wide[data-club][name=kit]`. None where only its tag is known.
// port: src/extractors/plugins/html/index.ts#selectorOf@55eb56a48db6
// port: src/extractors/plugins/html/index.ts#SELECTOR_SKIP@68fa1f98fca3
fn selector_of(tag: &str, attributes: &str) -> Option<String> {
    let says_nothing =
        js_regex!(r"^(?:id|class|style|type|href|src|alt|title|value|placeholder|tabindex|role|for|disabled|checked|selected|on\w+|aria-.*|data-bs-.*)$", "i");
    let is_plain = js_regex!(r"^[\w-]+$");
    let (mut id, mut classes, mut names) = ("", String::new(), String::new());
    for found in js_regex!(r#"([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?"#, "g").match_all(attributes) {
        let name = &*found.get(1).unwrap_or_default().to_lowercase();
        let value = trim(found.first_of(2..=4).unwrap_or_default());
        if name == "id" {
            id = if is_plain.test(value) { value } else { "" };
        } else if name == "class" {
            value.split(is_space).filter(|class| is_plain.test(*class)).for_each(|class| classes.extend([".", class]));
        } else if !says_nothing.test(name) && js_regex!(r"^[a-z][\w:-]*$").test(name) {
            let value = Some(value).filter(|value| js_regex!(r"^[\w-]{1,40}$").test(*value));
            names.extend(["[", name]);
            value.into_iter().for_each(|value| names.extend(["=", value]));
            names.push(']');
        }
    }
    let id = if id.is_empty() { String::new() } else { ["#", id].concat() };
    let found = [id, classes, names].concat();
    (!found.is_empty()).then(|| [tag, &found].concat())
}

/// The text of an element whose tag stands at a place of a line, if it is closed soon.
// port: src/extractors/plugins/html/index.ts#innerText@c3aec312355a
// port: src/core/cut-text.ts#shortened@e97596e42990
fn inner_text(lines: &[Cow<str>], row: usize, from: usize, tag: &str) -> Option<String> {
    let close = &["</", tag].concat();
    let mut text = String::new();
    let mut from = from;
    for line in lines[row..].iter().take(8) {
        let rest = &line[from..];
        from = 0;
        text.push(' ');
        let Some(end) = find_lower(rest, 0, close) else {
            text.push_str(rest);
            continue;
        };
        text.push_str(&rest[..end]);
        let inner = &text[text.find('>').map_or(0, |open| open + 1)..];
        let inner = js_regex!(r"<[^>]*>?|\{\{[\s\S]*?\}\}|&nbsp;", "g").replace(inner, " ");
        let inner = js_regex!(r"\s+", "g").replace(&*inner, " ");
        let inner = trim(&inner);
        return match units(inner) {
            0 => None,
            1..=60 => Some(inner.to_string()),
            _ => Some(cut_text(inner, 57).to_string() + "…"),
        };
    }
    None
}

/// A tag that opens an element.
struct Tag<'x> {
    name: &'x str,
    attributes: &'x str,
    inline: Option<Inline<'x>>,
    id: Option<&'x str>,
    /// Its place in the lines of the page.
    lines: &'x [Cow<'x, str>],
    row: usize,
    at: usize,
}

impl Tag<'_> {
    fn kind(&self) -> String {
        attribute(self.attributes, "type").unwrap_or(if self.name == "button" { "submit" } else { "text" }).to_lowercase()
    }

    /// What it says to its user.
    fn caption(&self) -> Option<String> {
        match self.name {
            "a" | "button" => inner_text(self.lines, self.row, self.at, self.name),
            "input" if matches!(&*self.kind(), "submit" | "button" | "reset") => {
                attribute(self.attributes, "value").map(trim).filter(|value| !value.is_empty()).map(str::to_string)
            }
            _ => None,
        }
    }

    /// It has the event and the handler that it says, or else this event and its own id.
    fn element<'t>(&self, element: &'static str, event: &str) -> InteractiveElement<'t> {
        let written = self.inline.as_ref();
        InteractiveElement {
            element,
            event: written.map_or(event, |inline| &inline.event).to_string().into(),
            handler: written.and_then(|inline| inline.handler).or(self.id).map(|handler| handler.to_string().into()),
            line: self.row as u32 + 1,
            caption: self.caption().map(Into::into),
            ..InteractiveElement::default()
        }
    }

    /// What it is to its user, and for a link that asks something first the link as well.
    // port: src/extractors/plugins/html/index.ts#FORM_CONTROL@eaba184221ed
    // port: src/extractors/plugins/html/index.ts#NATIVE_EVENT@577b0c425a5b
    // port: src/extractors/plugins/html/index.ts#ELEMENT_FOR_TAG@9ff563cd1f51
    // port: src/extractors/plugins/html/index.ts#SKIP_INPUT_TYPES@b7a175ad2c91
    fn elements<'t>(&self, forms: &mut Vec<OpenForm>) -> [Option<InteractiveElement<'t>>; 2] {
        let attributes = self.attributes;
        let href = || exact_attribute(attributes, "href").map(trim).filter(|href| is_address(href));
        let element = match (self.name, &*self.kind()) {
            ("form", _) => self.form(forms),
            ("button", "submit") | ("input", "submit" | "image") => self.submit(forms.last()),
            ("input", "checkbox" | "radio" | "hidden") => return [None, None],
            ("button", _) | ("input", "button" | "reset") => self.element("button", "click"),
            ("input", _) => self.element("input", "input"),
            ("select", _) => self.element("select", "change"),
            ("textarea", _) => self.element("textarea", "input"),
            ("a", _) if self.inline.is_none() => {
                let Some(href) = href() else { return [None, None] };
                with_request(self.element("link", "click"), linked_page(href))
            }
            _ => {
                let Some(inline) = &self.inline else { return [None, None] };
                let is_link = self.name == "a";
                let mut element = self.element(if is_link { "link" } else { "custom" }, "");
                element.handler = inline.handler.map(|handler| handler.to_string().into());
                let stays = || js_regex!(r"return\s+false|preventDefault").test(inline.text);
                let page = href().filter(|_| is_link).and_then(linked_page).filter(|_| !stays());
                let link = page.map(|page| with_request(InteractiveElement { event: "click".into(), ..element.clone() }, Some(page)));
                return [Some(element), link];
            }
        };
        [Some(element), None]
    }

    fn form<'t>(&self, forms: &mut Vec<OpenForm>) -> InteractiveElement<'t> {
        let attributes = self.attributes;
        let request = form_request(attributes, "action", "method", "GET");
        let method = exact_attribute(attributes, "method").unwrap_or("GET").to_uppercase();
        let own_view_post = request.is_none() && self.inline.is_none() && posts_to_own_view(attributes, &method);
        let element = InteractiveElement { own_view_post, ..self.element("form", "submit") };
        let form = OpenForm { method, request, own_view_post };
        let sent = form.request.as_ref().filter(|_| self.inline.is_none()).map(Request::again);
        forms.push(form);
        with_request(element, sent)
    }

    /// A control that sends a form: to where it says itself, or else to where the form does.
    fn submit<'t>(&self, form: Option<&OpenForm>) -> InteractiveElement<'t> {
        let attributes = self.attributes;
        let own = form_request(attributes, "formaction", "formmethod", form.map_or("GET", |form| &form.method));
        let request = own.or_else(|| form?.request.as_ref().map(Request::again));
        let is_plain = request.is_none() && self.inline.is_none() && form.is_some_and(|form| form.own_view_post);
        let own_view_post = is_plain && !js_regex!(r"(?:^|\s)formaction\s*=", "i").test(attributes);
        let element = InteractiveElement { own_view_post, ..self.element("button", "click") };
        with_request(element, request.filter(|_| self.inline.is_none()))
    }
}

impl Request {
    fn again(&self) -> Self {
        Request { method: self.method.clone(), path: self.path.clone() }
    }
}

/// Whether a link leaves its place in the page.
fn is_address(href: &str) -> bool {
    !href.is_empty() && !href.starts_with('#') && !js_regex!(r"^javascript:", "i").test(href)
}

/// An element that sends a request has the name of that as its handler.
fn with_request<'t>(element: InteractiveElement<'t>, request: Option<Request>) -> InteractiveElement<'t> {
    let Some(Request { method, path }) = request else { return element };
    let handler = Some(handler_of(&method, &path).into());
    InteractiveElement { handler, request: Some(ElementRequest { method: method.into(), target: path.into(), attribute: None }), ..element }
}

/// The controls, the links and the handlers of a page, and what they ask of the server.
// port: src/extractors/plugins/html/index.ts#extractHtmlInteractiveElements@4712a1dac7db
// port: src/extractors/plugins/html/index.ts#TAG_RE@795fcdbb4da5
// port: src/extractors/plugins/html/index.ts#READS_WRAPPED@995fdf3b5641
pub fn html_interactive_elements<'t>(given: &[&str]) -> Vec<InteractiveElement<'t>> {
    let lines = &*mask_markup(given);
    let may_scope = lines.iter().any(|line| may_have_scope(line));
    let mut found = Vec::new();
    let mut forms: Vec<OpenForm> = Vec::new();
    let mut scopes: Vec<Scope> = Vec::new();
    for (row, line) in lines.iter().enumerate() {
        // Up to there nothing was taken out of the line.
        let same = common_length(given[row], line);
        let mut column = Column::default();
        for tag in js_regex!(r"<\/?([a-zA-Z][\w-]*)\b([^>]*)", "g").match_all(&**line) {
            let name = &*tag.get(1).unwrap_or_default().to_ascii_lowercase();
            if tag.as_str().starts_with("</") {
                if name == "form" {
                    forms.pop();
                }
                if matches!(name, "body" | "html") {
                    scopes.clear();
                }
                match scopes.last_mut().filter(|scope| scope.tag == name) {
                    Some(scope) if scope.depth > 0 => scope.depth -= 1,
                    Some(_) => drop(scopes.pop()),
                    None => {}
                }
                continue;
            }
            let on_line = tag.get(2).unwrap_or_default();
            let is_read_on = matches!(name, "form" | "button" | "input" | "a");
            let is_wrapped = (may_scope || is_read_on) && tag.end() >= line.len();
            let whole = if is_wrapped { wrapped(on_line, &lines[row + 1..]) } else { on_line.into() };
            let scope = Some(&*whole).filter(|whole| may_scope && may_have_scope(whole)).and_then(scope_of);
            let is_closed = VOID_ELEMENTS.contains(&name) || trim_end(&whole).ends_with('/');
            match scope {
                Some(_) if is_closed => {}
                Some(scope) => scopes.push(Scope { tag: name.to_string(), depth: 0, name: scope.to_string() }),
                None => scopes.last_mut().filter(|scope| !is_closed && scope.tag == name).into_iter().for_each(|scope| scope.depth += 1),
            }
            let own_scope = scope.filter(|_| is_closed).or(scopes.last().map(|scope| &*scope.name));

            let attributes = if is_read_on { &*whole } else { on_line };
            let id = attribute(attributes, "id");
            let tag = Tag { name, attributes, inline: inline_handler(attributes), id, lines, row, at: tag.start() };
            for mut element in tag.elements(&mut forms).into_iter().flatten() {
                if tag.at <= same && (element.request.is_some() || element.own_view_post) {
                    element.column = Some(column.of(line, tag.at));
                }
                element.component_scope = own_scope.map(|scope| scope.to_string().into());
                let is_known = tag.inline.is_some() || element.request.is_some() || element.handler.as_deref().is_some_and(|handler| Some(handler) != id);
                element.selector = if is_known { None } else { selector_of(name, attributes).map(Into::into) };
                found.push(element);
            }
        }
    }
    found
}

/// The attributes of a tag that the end of its line does not close, with those on the lines behind it.
fn wrapped<'x>(attributes: &str, behind: &[Cow<str>]) -> Cow<'x, str> {
    let mut whole = attributes.to_string();
    for line in behind.iter().take(11) {
        let close = line.find('>');
        whole.push(' ');
        whole.push_str(&line[..close.unwrap_or(line.len())]);
        if close.is_some() {
            break;
        }
    }
    whole.into()
}

// port: src/extractors/plugins/html/index.ts#commonPrefixLength@878e9a989ab6
fn common_length(a: &str, b: &str) -> usize {
    a.bytes().zip(b.bytes()).position(|(a, b)| a != b).unwrap_or(a.len().min(b.len()))
}

/// Counts the units of a line, on from the place that was asked for last.
#[derive(Default)]
struct Column {
    at: usize,
    units: usize,
}

impl Column {
    fn of(&mut self, line: &str, at: usize) -> u32 {
        self.units += units(&line[self.at..at]);
        self.at = at;
        self.units as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each element as `button click save`, with what it has besides.
    fn elements(markup: &str) -> Vec<String> {
        let lines: Vec<&str> = markup.split('\n').collect();
        let shown = |element: InteractiveElement| {
            let mut out = format!("{} {} {}", element.element, element.event, element.handler.as_deref().unwrap_or("-"));
            let request = element.request.map(|request| [&*request.method, " ", &*request.target].concat());
            let own = element.own_view_post.then(|| "own".to_string());
            let column = element.column.map(|column| format!("@{}:{column}", element.line));
            let scope = element.component_scope.map(|scope| format!("in {scope}"));
            let caption = element.caption.map(|caption| format!("'{caption}'"));
            for part in [caption, own, request, column, scope, element.selector.map(Cow::into_owned)].into_iter().flatten() {
                out.push(' ');
                out.push_str(&part);
            }
            out
        };
        html_interactive_elements(&lines).into_iter().map(shown).collect()
    }

    fn masked(markup: &str) -> Vec<String> {
        mask_markup(&markup.split('\n').collect::<Vec<_>>()).into_iter().map(Cow::into_owned).collect()
    }

    #[test]
    fn comments_scripts_and_styles_are_no_markup() {
        assert_eq!(masked("a<!-- b --><!--c-->d<!-- e\nf\ng-->h"), ["ad", "", "h"]);
        assert_eq!(masked("<Script a>b</SCRIPT>c\n<style>d\ne\né</STYLE>f"), ["<Script a></SCRIPT>c", "<style>", "", " </STYLE>f"]);
        // `İ` is a unit longer in small letters.
        assert_eq!(masked("<script>\nİa</script>"), ["<script>", "   /script>"]);
        assert_eq!(masked("<script>İ</script>"), ["<script>/script>"]);
    }

    #[test]
    fn a_form_is_sent_by_its_controls() {
        let page = &[r#"<form method='post' action="/clubs?a=1"><input id=name><input id="n"><input type="checkbox">"#, r#"<button>Save</button><input type='submit' formaction='/kits' formmethod=get value=' Go '><input type="image" formmethod='get' formaction='/kits'></form><button id="b">x</button><button type=reset>y</button><button type="reset">z</button>"#].join("\n");
        let expected = [
            "form submit post_clubs POST /clubs @1:0",
            "input input - input#name",
            "input input n input#n",
            "button click post_clubs 'Save' POST /clubs @2:0",
            "button click post_kits 'Go' POST /kits @2:21",
            "button click kits GET /kits @2:89",
            "button click b 'x' button#b",
            "button click - 'y'",
            "button click - 'z'",
        ];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn a_control_has_the_event_of_its_kind() {
        let page = r#"<select class="wide  a:b"></select><textarea name="note"></textarea><input type="hidden"><input type="RADIO"><input type="reset" value=" "><input type="button" value="Kick"><div id="a"></div>"#;
        let expected = ["select change - select.wide", "textarea input - textarea[name=note]", "button click -", "button click - 'Kick'"];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn a_form_without_an_address_is_sent_to_its_own_page() {
        let page = &[r#"<form method="post" id="f"><button>Save</button><button formaction="{{ x }}">Kick</button></form>"#, r#"<form method="post" action=""></form><form method="post" hx-post="/a"></form><form method="post" onsubmit="go()"><button>a</button></form><form method="post" action="/a" onsubmit="go()"><button>a</button></form>"#].join("\n");
        let expected = [
            "form submit f own @1:0 form#f[method=post]",
            "button click - 'Save' own @1:27",
            "button click - 'Kick' button[formaction]",
            "form submit - own @2:0 form[method=post][action]",
            "form submit - form[method=post][hx-post]",
            "form onsubmit go",
            "button click - 'a'",
            "form onsubmit go",
            "button click post_a 'a' POST /a @2:186",
        ];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn what_closes_a_dialog_and_what_only_a_server_knows_is_not_sent() {
        let page = r#"<form method="dialog" action="/clubs"><button>Close</button></form><form action="{{ url }}"></form>"#;
        let expected = ["form submit - form[method=dialog][action]", "button click - 'Close'", "form submit - form[action]"];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn the_path_of_a_link_of_a_template_is_read() {
        let page = r#"<form th:action="@{/clubs/{id}(id=${club.id})}" method="post"></form><form th:action="@{~/clubs}"></form><form th:action="${url}"></form><form th:action="@{/a b}"></form>"#;
        let expected = [
            "form submit post_clubs_id POST /clubs/{id} @1:0",
            "form submit - form[th:action]",
            "form submit - form[th:action]",
            "form submit - form[th:action]",
        ];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn an_attribute_that_handles_an_event_names_its_function() {
        let page = r#"<b onclick="save( 1 )">a</b><b onClick='go.on'></b><b onclick={kick}></b><b onclick="a = 1"></b><p @click.stop="open()"></p><p data-ng-change='pick'></p><p @keyup="x > 1"></p><p v-on:custom="a"></p><button onclick="save()">Go</button><input ng-change="find()" type="text">"#;
        let expected = [
            "custom onclick save",
            "custom onclick go.on",
            "custom onclick kick",
            "custom onclick -",
            "custom onclick open",
            "custom onchange pick",
            "button onclick save 'Go'",
            "input onchange find",
        ];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn a_link_leads_to_a_page() {
        let page = r##"<a href="/clubs?a=1"> All <b>clubs</b> </a><a href="#top">a</a><a href=" javascript:go() ">b</a><a href="/kit.PDF">c</a><a href="https://league.example/a">d</a><a>e</a><a data-href="/f">f</a><a href="">g</a>"##;
        let expected = ["link click clubs 'All clubs' GET /clubs @1:0", "link click - 'c'", "link click - 'd'"];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn a_link_that_asks_something_first_still_leads_to_its_page() {
        let page = r#"<a href="/clubs/1/delete" onclick="return confirm('x')">a</a><a href="/clubs" onclick="go(); return false">b</a><a href="/a.html" onclick="go()">c</a><a onclick="go()">d</a>"#;
        let expected = [
            "link onclick confirm 'a'",
            "link click clubs_1_delete 'a' GET /clubs/1/delete @1:0",
            "link onclick go 'b'",
            "link onclick go 'c'",
            "link onclick go 'd'",
        ];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn an_element_belongs_to_the_component_around_it() {
        let page = &[
            r#"<div x-data="clubForm()"><div><i @click="a()"></i></div><i @click="b()"></i></div><i @click="c()"></i>"#,
            r#"<br x-data="{ a: 1 }" @click="d()"><p x-data="kit" @click="e()"/><i @click="f()"></i>"#,
            r#"<body data-ng-controller='ClubController as c'><section x-data="{}"><i @click="g()"></i></body><i @click="h()"></i>"#,
        ]
        .join("\n");
        let expected = [
            "custom onclick a in clubForm",
            "custom onclick b in clubForm",
            "custom onclick c",
            "custom onclick d in ",
            "custom onclick e in kit",
            "custom onclick f",
            "custom onclick g in ",
            "custom onclick h",
        ];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn a_tag_can_stand_on_several_lines() {
        let page = &[
            "<div",
            r#" x-data="kit""#,
            "><button",
            r#"  id="save" class="wide""#,
            r#"  type="button">Save</button></div>"#,
            "<b",
            r#" onclick="go()"></b><form"#,
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            r#" action="/late">"#,
        ]
        .join("\n");
        let expected = ["button click save 'Save' in kit button#save.wide", "form submit -"];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn an_element_says_how_a_script_can_find_it() {
        let page = r#"<button type="button" id="save" class="wide a:b red" data-club="7" name=kit data-text="a b" DATA-Bs-x="1" aria-label="k" @x="1" hidden></button><button type="button" id="a b"></button><button type="button">x</button>"#;
        let expected = ["button click save button#save.wide.red[data-club=7][name=kit][data-text][hidden]", "button click a b", "button click - 'x'"];
        assert_eq!(elements(page), expected);
    }

    #[test]
    fn a_caption_is_short_and_is_closed_soon() {
        let button = |inner: &str| elements(&["<button type='button'>", inner, "</button>"].concat()).concat();
        assert_eq!(button(&"a".repeat(60)), ["button click - '", &"a".repeat(60), "'"].concat());
        assert_eq!(button(&("a".repeat(56) + " bcde")), ["button click - '", &"a".repeat(56), " …'"].concat());
        assert_eq!(button("{{ name }}&nbsp;<i\n a>Go\n  now</i>"), "button click - 'Go now'");
        assert_eq!(button("1\n2\n3\n4\n5\n6\n7\n8"), "button click - '1 2 3 4 5 6 7 8'");
        assert_eq!(button("1\n2\n3\n4\n5\n6\n7\n8\n9"), "button click -");
    }

    #[test]
    fn a_column_counts_units() {
        let page = &[r#"İ😀<a href="/a">a</a><!-- b --><a href="/b">b</a>"#, r#"<!-- --><a href="/c">c</a>"#].join("\n");
        let expected = ["link click a 'a' GET /a @1:3", "link click b 'b' GET /b @1:21", "link click c 'c' GET /c @2:0"];
        assert_eq!(elements(page), expected);
    }
}
