# WO-12 Work Order: Comment System Backend

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Implement the comment system backend for CollabDoc: durable storage + REST API + anchoring comments to CRDT character positions. Frontend is NOT touched in this work order.

## Reference code (read these first)
- src/main/java/com/collabdoc/auth/DocAccessController.java  (bearer-token pattern, exception handler, AclService usage)
- src/main/java/com/collabdoc/auth/AclService.java            (roleFor, grant, members)
- src/main/java/com/collabdoc/auth/DocRole.java               (canWrite / canManage)
- src/main/java/com/collabdoc/auth/JwtTokenProvider.java      (parseToken)
- src/main/java/com/collabdoc/persistence/DocumentStore.java  (restore(docId) -> RgaDocument)
- src/main/java/com/collabdoc/crdt/RgaDocument.java / CharId.java
- src/main/resources/schema.sql

## Scope
- ADD a new package com.collabdoc.comment with: entity/model, repository (JdbcTemplate, follow AclService style), service, controller.
- ADD the comment table to src/main/resources/schema.sql.
- ADD tests under src/test/java/com/collabdoc/comment/.
- You MAY add ONE read-only method to RgaDocument.java (e.g. isVisible(CharId)) to support anchor tombstone detection. Do NOT change any existing insert/delete/merge logic. Do NOT change VectorClock.java.
- DO NOT touch any frontend file, gateway/, or existing Java files other than the single allowed read-only RgaDocument addition and schema.sql.

## Requirements
1. Table `comment` (H2 + MySQL 8 compatible, use `CREATE TABLE IF NOT EXISTS` style as in schema.sql):
   - id BIGINT AUTO_INCREMENT PRIMARY KEY
   - doc_id VARCHAR(255) NOT NULL
   - author VARCHAR(64) NOT NULL
   - content TEXT NOT NULL
   - anchor_lamport BIGINT NOT NULL
   - anchor_site_id VARCHAR(255) NOT NULL
   - parent_id BIGINT (nullable, top-level comment has null)
   - resolved BOOLEAN NOT NULL DEFAULT FALSE
   - created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
   - an index on (doc_id) for listing
2. REST endpoints on a new @RestController @RequestMapping("/api/docs") — mirror DocAccessController's bearer-token handling exactly (Authorization: Bearer *** InvalidTokenException -> 401):
   - POST /api/docs/{docId}/comments  body {content, anchorLamport, anchorSiteId, parentId?} -> create, returns the created comment with id
   - GET  /api/docs/{docId}/comments?resolved=false|true|all  -> list (default false = open only), newest first
   - POST /api/docs/{docId}/comments/{id}/resolve  -> toggle resolved (an explicit boolean in body is also acceptable; document which)
   - DELETE /api/docs/{docId}/comments/{id}  -> delete a comment and its replies
3. Permissions (via AclService.roleFor(docId, username)):
   - VIEWER cannot create/resolve/delete -> 403
   - create allowed for OWNER/EDITOR
   - resolve/delete allowed only for the comment author or the document OWNER; other EDITOR gets 403
   - every endpoint: token invalid/missing -> 401; user has no role on the document -> 403
4. Anchor tombstone detection:
   - Each returned comment includes `orphaned` boolean.
   - Compute it by loading the server replica via DocumentStore.restore(docId) and checking whether the anchor CharId (anchorLamport + anchorSiteId) is still a visible (non-tombstoned) character. Add the minimal read-only RgaDocument.isVisible(CharId) method if needed.
   - If the anchor id does not exist at all, treat as orphaned=true too.
   - Do NOT mutate the document during this check.
5. Bean validation: blank content -> 400; missing anchor fields -> 400; non-existent parentId -> 400.

## Acceptance
1. `bash mvn17.sh test` -> all tests pass, total > 86. New comment tests must cover: create/list/resolve/delete happy path, VIEWER create denied 403, non-author resolve/delete denied 403, invalid token 401, no-role 403, anchor visible -> orphaned=false, deleted anchor -> orphaned=true, delete cascade to replies.
2. Paste the real test output (the Tests run summary and BUILD SUCCESS line).

Before reporting: run the acceptance command and paste REAL output. Do not only describe what you changed. Do not git commit.
