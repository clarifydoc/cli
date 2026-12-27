use std::borrow::Cow;

/// The distributions of the modules that have another name than theirs (`import yaml` is PyYAML), by the key they compare
/// under.
const IMPORT_DISTRIBUTIONS: [(&str, &str); 30] = [
    ("yaml", "pyyaml"),
    ("PIL", "pillow"),
    ("sklearn", "scikit-learn"),
    ("bs4", "beautifulsoup4"),
    ("cv2", "opencv-python"),
    ("dateutil", "python-dateutil"),
    ("jwt", "pyjwt"),
    ("dotenv", "python-dotenv"),
    ("attr", "attrs"),
    ("serial", "pyserial"),
    ("Crypto", "pycryptodome"),
    ("Cryptodome", "pycryptodomex"),
    ("OpenSSL", "pyopenssl"),
    ("MySQLdb", "mysqlclient"),
    ("magic", "python-magic"),
    ("git", "gitpython"),
    ("docx", "python-docx"),
    ("pptx", "python-pptx"),
    ("slugify", "python-slugify"),
    ("multipart", "python-multipart"),
    ("jose", "python-jose"),
    ("socks", "pysocks"),
    ("skimage", "scikit-image"),
    ("zmq", "pyzmq"),
    ("gi", "pygobject"),
    ("googleapiclient", "google-api-python-client"),
    ("win32api", "pywin32"),
    ("win32con", "pywin32"),
    ("win32com", "pywin32"),
    ("pythoncom", "pywin32"),
];

/// The distribution that an import names, by the key it compares under: `django` for `django.db.models`, `pyyaml` for
/// `yaml`. None for a relative import.
// port: src/extractors/plugins/python/package-manifests.ts#pypiPackageManager.importKey@7cc4313bf9b9
pub(crate) fn import_key(source: &str) -> Option<Cow<'_, str>> {
    (!source.starts_with('.')).then(|| distribution_of_import(source))
}

// port: src/extractors/plugins/python/package-manifests.ts#distributionOfImport@48881825b450
fn distribution_of_import(source: &str) -> Cow<'_, str> {
    let mut parts = source.split('.');
    let head = parts.next().unwrap_or("");
    if head == "google" {
        // Many distributions share this one: the second part tells them apart, below `google.cloud` the third.
        let service = |part: Option<&str>| part.filter(|part| !part.is_empty()).map(|part| format!("google-cloud-{}", part.replace('_', "-").to_lowercase()));
        return match parts.next() {
            Some("cloud") => service(parts.next()).map_or("google".into(), Cow::from),
            Some("protobuf") => "protobuf".into(),
            Some("auth" | "oauth2") => "google-auth".into(),
            Some("api_core") => "google-api-core".into(),
            _ => "google".into(),
        };
    }
    match IMPORT_DISTRIBUTIONS.iter().find(|(module, _)| *module == head) {
        Some((_, distribution)) => Cow::from(*distribution),
        None => head.to_lowercase().replace('_', "-").into(),
    }
}
