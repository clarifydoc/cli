//! `path.posix` of Node, as far as the linker uses it. Paths of the project and of its imports, and no file system.

/// `a/b/c` → `a/b`; a path of one name is in `.`.
pub fn dirname(path: &str) -> &str {
    // The first character is the root, or part of a name: a slash there ends no folder.
    let first = path.chars().next().map_or(0, char::len_utf8);
    match path[first..].trim_end_matches('/').rfind('/') {
        Some(0) if path.starts_with('/') => "//",
        Some(at) => &path[..first + at],
        None if path.starts_with('/') => "/",
        None => ".",
    }
}

/// The ending of the last name with its dot: from its last dot, unless that begins the name (`.bashrc`).
pub fn extname(path: &str) -> &str {
    let name = path.trim_end_matches('/');
    let name = &name[name.rfind('/').map_or(0, |at| at + 1)..];
    match name.rfind('.') {
        None | Some(0) => "",
        Some(_) if name == ".." => "",
        Some(at) => &name[at..],
    }
}

/// The path without empty and `.` parts, each `..` taken with the folder before it. One above the start stays, unless
/// the path begins at the root; so does a slash at the end.
pub fn normalize(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let root = path.starts_with('/');
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => match parts.last() {
                Some(&last) if last != ".." => {
                    parts.pop();
                }
                _ if root => {}
                _ => parts.push(".."),
            },
            _ => parts.push(part),
        }
    }
    let end = if path.ends_with('/') { "/" } else { "" };
    match (parts.is_empty(), root) {
        (true, true) => "/".to_string(),
        (true, false) => [".", end].concat(),
        (false, true) => ["/", &parts.join("/"), end].concat(),
        (false, false) => [&parts.join("/"), end].concat(),
    }
}

/// `path.posix.join` of two paths.
pub fn join(dir: &str, path: &str) -> String {
    let between = if dir.is_empty() || path.is_empty() { "" } else { "/" };
    normalize(&[dir, between, path].concat())
}

/// `path.posix.relative` of two paths that both begin where the project does. Node puts the folder that it runs in before
/// each of them, which changes nothing as long as neither leaves the project.
pub fn relative(from: &str, to: &str) -> String {
    let (from, to) = (normalize(from), normalize(to));
    let parts = |path: &str| path.split('/').filter(|part| !matches!(*part, "" | ".")).map(str::to_string).collect::<Vec<_>>();
    let (from, to) = (parts(&from), parts(&to));
    let shared = from.iter().zip(&to).take_while(|(one, other)| one == other).count();
    let up = from[shared..].iter().map(|_| "..");
    up.chain(to[shared..].iter().map(String::as_str)).collect::<Vec<_>>().join("/")
}
