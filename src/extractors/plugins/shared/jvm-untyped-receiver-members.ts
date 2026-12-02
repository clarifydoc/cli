/**
 * Library members a plain receiver the project cannot type (`groupCaptor.capture`, `javaClass.getResourceAsStream`,
 * `git.getRepository.resolve`) calls far more often than a project method that shares the name: Mockito's `ArgumentCaptor`, the class
 * loader's resources, JGit's `resolve`. Never linked by name-uniqueness; a typed receiver is unaffected.
 */
export const JVM_UNTYPED_RECEIVER_MEMBERS: readonly string[] = ["capture", "getResource", "getResourceAsStream", "resolve"];
