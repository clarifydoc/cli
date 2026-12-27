/**
 * The JDK's exception and error classes by simple name, each with its superclass: what the JVM languages (Java, Kotlin,
 * Groovy, Scala) state as `calls.libraryAncestors`, so a library exception passed beside a `Throwable` parameter fits it as
 * a subtype. The type key drops the package, so a name other libraries commonly declare with another superclass is left
 * out: its ancestors are not the name's to say. So are `TimeoutException`, `ParseException`, `AccessDeniedException`,
 * `SignatureException`, `ValidationException`, and the JDK's `ConnectException`, `BindException`, `ProtocolException`,
 * `KeyException`, `InvalidKeyException` and `NamingException` (a messaging connector's, a web framework's binding error,
 * an HTTP client's, a token library's and a directory client's namesakes extend `RuntimeException` or `Exception`).
 * Leaf data (the plugins' call hooks import it).
 */
import { ownValue } from "../../shared/own-value.js";

const SUPERCLASS: Readonly<Record<string, string>> = {
  Exception: "Throwable",
  Error: "Throwable",
  RuntimeException: "Exception",
  // java.lang
  IllegalArgumentException: "RuntimeException",
  IllegalStateException: "RuntimeException",
  NullPointerException: "RuntimeException",
  IndexOutOfBoundsException: "RuntimeException",
  ArrayIndexOutOfBoundsException: "IndexOutOfBoundsException",
  StringIndexOutOfBoundsException: "IndexOutOfBoundsException",
  ClassCastException: "RuntimeException",
  ArithmeticException: "RuntimeException",
  NumberFormatException: "IllegalArgumentException",
  UnsupportedOperationException: "RuntimeException",
  ArrayStoreException: "RuntimeException",
  NegativeArraySizeException: "RuntimeException",
  SecurityException: "RuntimeException",
  IllegalMonitorStateException: "RuntimeException",
  IllegalThreadStateException: "IllegalArgumentException",
  EnumConstantNotPresentException: "RuntimeException",
  TypeNotPresentException: "RuntimeException",
  ReflectiveOperationException: "Exception",
  ClassNotFoundException: "ReflectiveOperationException",
  NoSuchMethodException: "ReflectiveOperationException",
  NoSuchFieldException: "ReflectiveOperationException",
  InstantiationException: "ReflectiveOperationException",
  IllegalAccessException: "ReflectiveOperationException",
  InvocationTargetException: "ReflectiveOperationException",
  UndeclaredThrowableException: "RuntimeException",
  CloneNotSupportedException: "Exception",
  InterruptedException: "Exception",
  VirtualMachineError: "Error",
  OutOfMemoryError: "VirtualMachineError",
  StackOverflowError: "VirtualMachineError",
  InternalError: "VirtualMachineError",
  LinkageError: "Error",
  NoClassDefFoundError: "LinkageError",
  ExceptionInInitializerError: "LinkageError",
  UnsatisfiedLinkError: "LinkageError",
  ClassFormatError: "LinkageError",
  IncompatibleClassChangeError: "LinkageError",
  NoSuchMethodError: "IncompatibleClassChangeError",
  NoSuchFieldError: "IncompatibleClassChangeError",
  AbstractMethodError: "IncompatibleClassChangeError",
  AssertionError: "Error",
  // java.util, java.util.concurrent, java.util.regex, java.time
  NoSuchElementException: "RuntimeException",
  InputMismatchException: "NoSuchElementException",
  ConcurrentModificationException: "RuntimeException",
  EmptyStackException: "RuntimeException",
  MissingResourceException: "RuntimeException",
  IllegalFormatException: "IllegalArgumentException",
  PatternSyntaxException: "IllegalArgumentException",
  ExecutionException: "Exception",
  CompletionException: "RuntimeException",
  CancellationException: "IllegalStateException",
  RejectedExecutionException: "RuntimeException",
  BrokenBarrierException: "Exception",
  DateTimeException: "RuntimeException",
  DateTimeParseException: "DateTimeException",
  UnsupportedTemporalTypeException: "DateTimeException",
  // java.io, java.nio, java.net
  IOException: "Exception",
  UncheckedIOException: "RuntimeException",
  FileNotFoundException: "IOException",
  EOFException: "IOException",
  UnsupportedEncodingException: "IOException",
  UTFDataFormatException: "IOException",
  InterruptedIOException: "IOException",
  ObjectStreamException: "IOException",
  InvalidClassException: "ObjectStreamException",
  InvalidObjectException: "ObjectStreamException",
  NotSerializableException: "ObjectStreamException",
  StreamCorruptedException: "ObjectStreamException",
  CharacterCodingException: "IOException",
  MalformedInputException: "CharacterCodingException",
  UnmappableCharacterException: "CharacterCodingException",
  FileSystemException: "IOException",
  NoSuchFileException: "FileSystemException",
  FileAlreadyExistsException: "FileSystemException",
  DirectoryNotEmptyException: "FileSystemException",
  NotDirectoryException: "FileSystemException",
  InvalidPathException: "IllegalArgumentException",
  ClosedChannelException: "IOException",
  BufferOverflowException: "RuntimeException",
  BufferUnderflowException: "RuntimeException",
  SocketException: "IOException",
  SocketTimeoutException: "InterruptedIOException",
  UnknownHostException: "IOException",
  MalformedURLException: "IOException",
  URISyntaxException: "Exception",
  // java.sql
  SQLException: "Exception",
  SQLWarning: "SQLException",
  DataTruncation: "SQLWarning",
  BatchUpdateException: "SQLException",
  SQLClientInfoException: "SQLException",
  SQLRecoverableException: "SQLException",
  SQLNonTransientException: "SQLException",
  SQLDataException: "SQLNonTransientException",
  SQLFeatureNotSupportedException: "SQLNonTransientException",
  SQLIntegrityConstraintViolationException: "SQLNonTransientException",
  SQLInvalidAuthorizationSpecException: "SQLNonTransientException",
  SQLNonTransientConnectionException: "SQLNonTransientException",
  SQLSyntaxErrorException: "SQLNonTransientException",
  SQLTransientException: "SQLException",
  SQLTimeoutException: "SQLTransientException",
  SQLTransactionRollbackException: "SQLTransientException",
  SQLTransientConnectionException: "SQLTransientException",
  // java.security, javax.crypto, javax.naming, the XML APIs
  GeneralSecurityException: "Exception",
  NoSuchAlgorithmException: "GeneralSecurityException",
  InvalidKeySpecException: "GeneralSecurityException",
  CertificateException: "GeneralSecurityException",
  InvalidAlgorithmParameterException: "GeneralSecurityException",
  NoSuchPaddingException: "GeneralSecurityException",
  BadPaddingException: "GeneralSecurityException",
  IllegalBlockSizeException: "GeneralSecurityException",
  PrivilegedActionException: "Exception",
  SAXException: "Exception",
  SAXParseException: "SAXException",
  ParserConfigurationException: "Exception",
  TransformerException: "Exception",
  XMLStreamException: "Exception",
};

/** The interfaces a class of the table implements besides its superclasses': every `Throwable` is `Serializable`. */
const INTERFACES: Readonly<Record<string, readonly string[]>> = {
  Throwable: ["Serializable"],
  SQLException: ["Iterable"],
};

/** Each class's supertypes, nearest first: computed once, so the overload pass reads them without building a list per call. */
const ANCESTORS: ReadonlyMap<string, readonly string[]> = new Map(
  ["Throwable", ...Object.keys(SUPERCLASS)].map((name): [string, readonly string[]] => {
    const out: string[] = [];
    for (let t: string | undefined = name; t; t = ownValue(SUPERCLASS, t)) {
      if (t !== name) out.push(t);
      for (const i of ownValue(INTERFACES, t) ?? []) if (!out.includes(i)) out.push(i);
    }
    return [name, Object.freeze(out)];
  }),
);

/**
 * The supertypes of a JDK exception or error class by simple name, nearest first (`NoSuchElementException` →
 * `RuntimeException`, `Exception`, `Throwable`, `Serializable`), `Throwable`'s own included; undefined for a name the table
 * does not hold.
 */
export function jvmLibraryAncestors(name: string): readonly string[] | undefined {
  return ANCESTORS.get(name);
}
