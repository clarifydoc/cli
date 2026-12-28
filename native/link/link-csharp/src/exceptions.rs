//! The exceptions of .NET with what stands above them. A name that libraries often give a class with another base is not here.

fn base(name: &str) -> Option<&'static str> {
    Some(match name {
        "SystemException" | "ApplicationException" | "AggregateException" | "HttpRequestException" => "Exception",
        "ArgumentException"
        | "InvalidOperationException"
        | "NotSupportedException"
        | "NotImplementedException"
        | "NullReferenceException"
        | "IndexOutOfRangeException"
        | "FormatException"
        | "InvalidCastException"
        | "ArithmeticException"
        | "TimeoutException"
        | "OperationCanceledException"
        | "UnauthorizedAccessException"
        | "OutOfMemoryException"
        | "StackOverflowException"
        | "InvalidProgramException"
        | "KeyNotFoundException"
        | "ThreadInterruptedException"
        | "IOException"
        | "InvalidDataException"
        | "ExternalException"
        | "DataException"
        | "XmlException"
        | "SecurityException"
        | "CryptographicException"
        | "SerializationException" => "SystemException",
        "ArgumentNullException" | "ArgumentOutOfRangeException" | "InvalidEnumArgumentException" => "ArgumentException",
        "ObjectDisposedException" | "WebException" => "InvalidOperationException",
        "PlatformNotSupportedException" => "NotSupportedException",
        "UriFormatException" => "FormatException",
        "OverflowException" | "DivideByZeroException" => "ArithmeticException",
        "TaskCanceledException" => "OperationCanceledException",
        "TargetInvocationException" => "ApplicationException",
        "FileNotFoundException" | "DirectoryNotFoundException" | "PathTooLongException" | "EndOfStreamException" | "FileLoadException" => "IOException",
        "Win32Exception" | "DbException" => "ExternalException",
        "SocketException" => "Win32Exception",
        "RegexMatchTimeoutException" => "TimeoutException",
        _ => return None,
    })
}

/// The classes above it, the nearest first, and the interface that all of them have. Nothing for a class that the table does not
/// hold.
// port: src/extractors/plugins/csharp/library-exceptions.ts#csharpLibraryAncestors@1ea25abf29a3
pub(crate) fn library_ancestors(name: &str) -> Option<Vec<&'static str>> {
    let above: Vec<&str> = std::iter::successors(base(name), |class| base(class)).collect();
    (name == "Exception" || !above.is_empty()).then(|| [&above[..], &["ISerializable"]].concat())
}
