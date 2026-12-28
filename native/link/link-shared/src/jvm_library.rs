//! The exceptions and errors of the JDK with what stands above them, as the languages of its virtual machine state them. A name
//! that other libraries give a class of another kind is not here (`src/extractors/plugins/shared/jvm-library-ancestors.ts`).

fn superclass(name: &str) -> Option<&'static str> {
    Some(match name {
        "Exception" | "Error" => "Throwable",
        "RuntimeException"
        | "ReflectiveOperationException"
        | "CloneNotSupportedException"
        | "InterruptedException"
        | "ExecutionException"
        | "BrokenBarrierException"
        | "IOException"
        | "URISyntaxException"
        | "SQLException"
        | "GeneralSecurityException"
        | "PrivilegedActionException"
        | "SAXException"
        | "ParserConfigurationException"
        | "TransformerException"
        | "XMLStreamException" => "Exception",
        "IllegalArgumentException"
        | "IllegalStateException"
        | "NullPointerException"
        | "IndexOutOfBoundsException"
        | "ClassCastException"
        | "ArithmeticException"
        | "UnsupportedOperationException"
        | "ArrayStoreException"
        | "NegativeArraySizeException"
        | "SecurityException"
        | "IllegalMonitorStateException"
        | "EnumConstantNotPresentException"
        | "TypeNotPresentException"
        | "UndeclaredThrowableException"
        | "NoSuchElementException"
        | "ConcurrentModificationException"
        | "EmptyStackException"
        | "MissingResourceException"
        | "CompletionException"
        | "RejectedExecutionException"
        | "DateTimeException"
        | "UncheckedIOException"
        | "BufferOverflowException"
        | "BufferUnderflowException" => "RuntimeException",
        "ArrayIndexOutOfBoundsException" | "StringIndexOutOfBoundsException" => "IndexOutOfBoundsException",
        "NumberFormatException" | "IllegalThreadStateException" | "IllegalFormatException" | "PatternSyntaxException" | "InvalidPathException" => {
            "IllegalArgumentException"
        }
        "ClassNotFoundException"
        | "NoSuchMethodException"
        | "NoSuchFieldException"
        | "InstantiationException"
        | "IllegalAccessException"
        | "InvocationTargetException" => "ReflectiveOperationException",
        "VirtualMachineError" | "LinkageError" | "AssertionError" => "Error",
        "OutOfMemoryError" | "StackOverflowError" | "InternalError" => "VirtualMachineError",
        "NoClassDefFoundError" | "ExceptionInInitializerError" | "UnsatisfiedLinkError" | "ClassFormatError" | "IncompatibleClassChangeError" => "LinkageError",
        "NoSuchMethodError" | "NoSuchFieldError" | "AbstractMethodError" => "IncompatibleClassChangeError",
        "InputMismatchException" => "NoSuchElementException",
        "CancellationException" => "IllegalStateException",
        "DateTimeParseException" | "UnsupportedTemporalTypeException" => "DateTimeException",
        "FileNotFoundException"
        | "EOFException"
        | "UnsupportedEncodingException"
        | "UTFDataFormatException"
        | "InterruptedIOException"
        | "ObjectStreamException"
        | "CharacterCodingException"
        | "FileSystemException"
        | "ClosedChannelException"
        | "SocketException"
        | "UnknownHostException"
        | "MalformedURLException" => "IOException",
        "InvalidClassException" | "InvalidObjectException" | "NotSerializableException" | "StreamCorruptedException" => "ObjectStreamException",
        "MalformedInputException" | "UnmappableCharacterException" => "CharacterCodingException",
        "NoSuchFileException" | "FileAlreadyExistsException" | "DirectoryNotEmptyException" | "NotDirectoryException" => "FileSystemException",
        "SocketTimeoutException" => "InterruptedIOException",
        "SQLWarning" | "BatchUpdateException" | "SQLClientInfoException" | "SQLRecoverableException" | "SQLNonTransientException" | "SQLTransientException" => {
            "SQLException"
        }
        "DataTruncation" => "SQLWarning",
        "SQLDataException"
        | "SQLFeatureNotSupportedException"
        | "SQLIntegrityConstraintViolationException"
        | "SQLInvalidAuthorizationSpecException"
        | "SQLNonTransientConnectionException"
        | "SQLSyntaxErrorException" => "SQLNonTransientException",
        "SQLTimeoutException" | "SQLTransactionRollbackException" | "SQLTransientConnectionException" => "SQLTransientException",
        "NoSuchAlgorithmException"
        | "InvalidKeySpecException"
        | "CertificateException"
        | "InvalidAlgorithmParameterException"
        | "NoSuchPaddingException"
        | "BadPaddingException"
        | "IllegalBlockSizeException" => "GeneralSecurityException",
        "SAXParseException" => "SAXException",
        _ => return None,
    })
}

/// What a class of the table implements beside what the classes above it do.
fn interface(name: &str) -> Option<&'static str> {
    match name {
        "Throwable" => Some("Serializable"),
        "SQLException" => Some("Iterable"),
        _ => None,
    }
}

/// The types above the class, the nearest first. Nothing for a class that the table does not hold.
// port: src/extractors/plugins/shared/jvm-library-ancestors.ts#(map)@1d24d4c395d2
// port: src/extractors/plugins/shared/jvm-library-ancestors.ts#jvmLibraryAncestors@06dd747843be
pub fn jvm_library_ancestors(name: &str) -> Option<Vec<&'static str>> {
    let mut nearest = superclass(name);
    if nearest.is_none() && name != "Throwable" {
        return None;
    }
    let mut above: Vec<&str> = interface(name).into_iter().collect();
    while let Some(class) = nearest {
        above.push(class);
        above.extend(interface(class));
        nearest = superclass(class);
    }
    Some(above)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_class_of_the_library_names_what_stands_above_it() {
        assert_eq!(
            jvm_library_ancestors("NumberFormatException"),
            Some(vec!["IllegalArgumentException", "RuntimeException", "Exception", "Throwable", "Serializable"])
        );
        assert_eq!(jvm_library_ancestors("SQLWarning"), Some(vec!["SQLException", "Iterable", "Exception", "Throwable", "Serializable"]));
        assert_eq!([jvm_library_ancestors("Throwable"), jvm_library_ancestors("Club")], [Some(vec!["Serializable"]), None]);
    }
}
