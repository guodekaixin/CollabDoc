# WO-38 / backend: grant must name a real account

## Problem found during PM acceptance

`POST /api/docs/{docId}/grant` accepts any string as the target username and
writes it straight into `doc_acl`. Two real cases reproduced on the running
server today:

- `{"username":"no-such-user-zz","role":"VIEWER"}` -> 200, ghost row appears in
  the members panel
- `{"username":"<80 chars>","role":"VIEWER"}` -> 200, same

Second, related footgun: the OWNER can grant himself `EDITOR`/`VIEWER`, which
rewrites his own row and silently strips the document from him - nobody can
grant access afterwards.

## Scope - exactly these 3 files plus tests

- src/main/java/.../auth/UserDirectory.java      (new)
- src/main/java/.../auth/DocAccessController.java
- src/test/java/.../auth/DocAccessControllerTest.java
Plus, only if a unit test is warranted:
- src/test/java/.../auth/UserDirectoryTest.java  (new, optional)

Do NOT touch AclService, DocAccessControllerTest's existing cases, the
frontend, the WebSocket gateway, docs or README. No commit, no push.

## A. New component UserDirectory

    package <same as siblings>;

    /** Read-only lookup of registered accounts (the app_user table). */
    @Component
    public class UserDirectory {
        private final JdbcTemplate jdbcTemplate;
        public UserDirectory(JdbcTemplate jdbcTemplate) { ... }

        /** @return true when a row with this exact username exists */
        public boolean userExists(String username) {
            if (username == null || username.isBlank()) return false;
            Integer count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM app_user WHERE username = ?", Integer.class,
                username.trim());
            return count != null && count > 0;
        }
    }

Keep the existing javadoc style of this package (sentence case, `<p>` paragraphs,
explain WHY rather than restating the code).

## B. DocAccessController.grant - two new guards

Insert AFTER the `role == null` check and AFTER the OWNER check, BEFORE
`aclService.grant(...)`:

1. Target must be a registered account:

        String target = request.username().trim();
        if (!userDirectory.userExists(target)) {
            return ResponseEntity.badRequest().body(
                new ErrorResponse("no account named \"" + target + "\""));
        }

   Trim before the check and pass the trimmed value to `aclService.grant` and
   to `GrantResponse`, so `" bob "` and `"bob"` cannot become two rows.

2. The OWNER cannot rewrite his own role:

        if (target.equals(username)) {
            return ResponseEntity.badRequest().body(
                new ErrorResponse("you cannot change your own role"));
        }

Also return 400 when the trimmed target is longer than 32 characters
(`"username is too long"`), before hitting the database - registration has no
length limit today, so a 80-char ghost row must be impossible from this path.

Constructor injection: add `UserDirectory` to the existing constructor and its
unit tests' `new DocAccessController(...)` call sites **only where they are
yours to update** - if `DocAccessControllerTest` builds the controller directly,
extend that construction with a mock/stub that reports the users the existing
tests expect (bob/carol/dave - read the file, do not guess names). Do not weaken
existing assertions.

## C. Tests to add in DocAccessControllerTest

1. `grantToUnknownUserIsRejected` - 400, message mentions the name, and
   `aclService.members(DOC)` unchanged.
2. `grantToOverlongUsernameIsRejected` - 400 `username is too long`.
3. `grantToSelfIsRejected` - owner granting himself VIEWER -> 400
   `you cannot change your own role`, role stays OWNER.
4. `grantTrimsSurroundingWhitespace` - `" bob "` -> 200, member stored as `bob`.

Use MockMvc like the neighbouring tests. Keep names in the file's existing style.

## Acceptance (run and paste REAL output)

1. `bash mvn17.sh test` -> Tests run: <all>, Failures: 0, Errors: 0, Skipped: 0 / BUILD SUCCESS (was 148, now 148 + 4 = 152; if your number differs, explain why in the report)
2. `grep -n "userExists\|cannot change your own role\|username is too long" src/main/java/.../auth/DocAccessController.java` -> all three present
3. `git status --short` -> only the files listed in Scope
4. `curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:18090/api/docs/p2owner/grant -H "Content-Type: application/json" -d '{"username":"no-such-user-zz","role":"VIEWER"}'` -> 401 (no token; just prove the endpoint still answers, and say so)

Report: the guards added, the final test count with the real surefire line, and
the rollback command:
  git checkout -- src/main/java/.../auth/DocAccessController.java src/test/java/.../auth/DocAccessControllerTest.java && rm -f src/main/java/.../auth/UserDirectory.java
(use the real package path, not `...`)

Keep the final report ASCII/CJK only - no arrows, no U+2212 minus, no check marks.
