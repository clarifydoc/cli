use link_shared::ancestor_dirs;

/// The top-level modules of the standard library, those of older versions too: old code still imports them. Sorted.
#[rustfmt::skip]
const STANDARD_MODULES: [&str; 210] = [
    "__future__", "abc", "aifc", "argparse", "array", "ast", "asynchat", "asyncio", "asyncore", "atexit", "audioop", "base64", "bdb", "binascii",
    "bisect", "builtins", "bz2", "cProfile", "calendar", "cgi", "cgitb", "chunk", "cmath", "cmd", "code", "codecs", "codeop", "collections",
    "colorsys", "compileall", "concurrent", "configparser", "contextlib", "contextvars", "copy", "copyreg", "crypt", "csv", "ctypes", "curses",
    "dataclasses", "datetime", "dbm", "decimal", "difflib", "dis", "distutils", "doctest", "email", "encodings", "ensurepip", "enum", "errno",
    "faulthandler", "fcntl", "filecmp", "fileinput", "fnmatch", "fractions", "ftplib", "functools", "gc", "getopt", "getpass", "gettext", "glob",
    "graphlib", "grp", "gzip", "hashlib", "heapq", "hmac", "html", "http", "imaplib", "imghdr", "imp", "importlib", "inspect", "io", "ipaddress",
    "itertools", "json", "keyword", "lib2to3", "linecache", "locale", "logging", "lzma", "mailbox", "mailcap", "marshal", "math", "mimetypes", "mmap",
    "modulefinder", "msilib", "msvcrt", "multiprocessing", "netrc", "nis", "nntplib", "ntpath", "numbers", "opcode", "operator", "optparse", "os",
    "ossaudiodev", "pathlib", "pdb", "pickle", "pickletools", "pipes", "pkgutil", "platform", "plistlib", "poplib", "posix", "posixpath", "pprint",
    "profile", "pstats", "pty", "pwd", "py_compile", "pyclbr", "pydoc", "pyexpat", "queue", "quopri", "random", "re", "readline", "reprlib",
    "resource", "rlcompleter", "runpy", "sched", "secrets", "select", "selectors", "shelve", "shlex", "shutil", "signal", "site", "smtpd", "smtplib",
    "sndhdr", "socket", "socketserver", "spwd", "sqlite3", "sre_compile", "sre_constants", "sre_parse", "ssl", "stat", "statistics", "string",
    "stringprep", "struct", "subprocess", "sunau", "symtable", "sys", "sysconfig", "syslog", "tabnanny", "tarfile", "telnetlib", "tempfile",
    "termios", "textwrap", "threading", "time", "timeit", "tkinter", "token", "tokenize", "tomllib", "trace", "traceback", "tracemalloc", "tty",
    "turtle", "types", "typing", "unicodedata", "unittest", "urllib", "uu", "uuid", "venv", "warnings", "wave", "weakref", "webbrowser", "winreg",
    "winsound", "wsgiref", "xdrlib", "xml", "xmlrpc", "zipapp", "zipfile", "zipimport", "zlib", "zoneinfo",
];

/// Whether an import loads the standard library. Python looks into the directory of the script that runs first, so a module
/// of the project there takes the name. Only a directory that is no package (without `__init__.py`) can be that one, so
/// `league/types.py` in the package `league` is `league.types` and never `types`, while a `calendar/` beside `manage.py` is
/// the `calendar` that its views import. The root of the project counts in any case.
// port: src/extractors/plugins/python/standard-library.ts#pythonStandardImport@36f24e214943
pub(crate) fn standard_import(importing: &str, source: &str, has_file: &dyn Fn(&str) -> bool) -> bool {
    let top = source.split('.').next().unwrap_or(source);
    if STANDARD_MODULES.binary_search(&top).is_err() {
        return false;
    }
    let taken = |dir: &str| {
        let below = |rest: &str| if dir.is_empty() { has_file(rest) } else { has_file(&format!("{dir}/{rest}")) };
        (dir.is_empty() || !below("__init__.py")) && (below(&format!("{top}.py")) || below(&format!("{top}/__init__.py")))
    };
    !ancestor_dirs(importing).any(taken)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_modules_are_in_the_order_that_they_are_looked_up_by() {
        assert!(STANDARD_MODULES.is_sorted());
    }
}
