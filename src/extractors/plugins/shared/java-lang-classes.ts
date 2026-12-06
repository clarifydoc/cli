/**
 * The `java.lang` classes every JVM language's default imports name and a project class of its own may share: the part
 * of `java.lang` Groovy, Kotlin and Scala each list in their `defaultImportedClasses`. Leaf data (the manifests import it).
 */
export const JAVA_LANG_CLASSES: readonly string[] = [
  "Object", "Class", "Thread", "Runnable", "Process", "ProcessBuilder", "Runtime", "System", "Math", "Integer", "Void",
  "Record", "AutoCloseable", "StringBuffer", "ThreadLocal", "ClassLoader", "Package", "Module", "StackTraceElement",
];
