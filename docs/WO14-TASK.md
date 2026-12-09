# WO-14 Work Order: Version History, Restore & Diff Backend

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Implement document version history: list saved versions, restore the document to an older version, and diff two versions. Restore must be append-only (never rewrite or delete op_log history) and must keep a live editing room consistent with durable storage. Frontend is NOT touched in this work order.

## Key fact about the storage model (read carefully)
The CRDT is append-only: a character is never physically removed, only tombstoned, and the authoritative state is `RgaDocument` rebuilt by replaying `op_log`. Therefore "restore version N" CANNOT overwrite rows. It must APPEND a new batch of INSERT/DELETE operations that transforms the current visible text into version N's text, and it must leave all prior op_log rows untouched so the restore itself can be undone.

## Reference code (read these first)
- src/main/java/com/collabdoc/persistence/DocumentStore.java   (replay / restore(docId) / onOperation)
- src/main/java/com/collabdoc/persistence/OpLogRepository.java (findAll(docId), count(docId), save(docId, op), serialize)
- src/main/java/com/collabdoc/crdt/RgaDocument.java            (content, isVisible, lamportClock, applyRemote, localInsert/localDelete)
- src/main/java/com/collabdoc/crdt/Operation.java, CharId.java
- src/main/java/com/collabdoc/gateway/RoomManager.java, Room.java (room(docId) is package-private; Room.apply / Room.broadcast are package-private)
- src/main/java/com/collabdoc/auth/DocAccessController.java, AclService.java, DocRole.java, JwtTokenProvider.java
- src/main/resources/schema.sql

## Scope
- ADD a new package com.collabdoc.version with: VersionRepository (JdbcTemplate), VersionService, VersionController, and small model/DTO types (e.g. DocumentVersion, VersionDiff).
- ADD table `doc_version` to schema.sql.
- ALLOWED edits to existing files, nothing else:
  1. RgaDocument.java: add ONE read-only method `List<VisibleChar> visibleSequence()` returning the non-tombstoned characters in document order as (CharId id, char value) pairs (define a small public record VisibleChar, or return List<CharId> plus a parallel accessor — your choice, but it must be read-only). Do NOT change insert/delete/merge logic.
  2. RoomManager.java: add ONE public method to apply a batch of operations to a live room and broadcast them, so a REST restore does not leave the in-memory replica out of sync with op_log. It must be a no-op when the room is not live. (Room.apply/Room.broadcast are package-private but RoomManager is in the same package, so it can call them.)
  3. OpLogRepository.java: only if needed, widen `serialize(Operation)` from package-private to public so the broadcast code can encode an operation. Do NOT change any SQL or behaviour.
- DO NOT touch frontend files, awareness/, comment/, gateway handler logic, or any other existing file.

## Requirements

### 1. Table `doc_version` (H2 + MySQL 8 compatible; follow schema.sql style)
- id BIGINT AUTO_INCREMENT PRIMARY KEY
- doc_id VARCHAR(255) NOT NULL
- version_no INT NOT NULL
- content TEXT NOT NULL
- op_count INT NOT NULL
- created_by VARCHAR(64) NOT NULL
- label VARCHAR(255)
- created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
- UNIQUE (doc_id, version_no)
- INDEX on (doc_id, version_no)

### 2. REST endpoints on @RestController @RequestMapping("/api/docs") (mirror DocAccessController bearer handling: Authorization: Bearer ***, InvalidTokenException -> 401, ErrorResponse body)
- POST /api/docs/{docId}/versions   body {label?}   -> create a version from the CURRENT replayed content; version_no = (current max for doc) + 1. Returns the created version metadata (no full content needed, but a short preview is fine).
- GET  /api/docs/{docId}/versions   -> list versions newest-first: [{versionNo, opCount, createdBy, label, createdAt, preview}]
- POST /api/docs/{docId}/versions/{versionNo}/restore  -> append operations that transform current content into that version's content (see 4), then return {restoredVersionNo, appendedOperations, newVersionNo} where newVersionNo is the automatic "pre-restore" checkpoint described in 4.
- GET  /api/docs/{docId}/versions/diff?from=N&to=M   -> line-level diff; `to` may be the literal `current`. Returns {from, to, additions, deletions, lines:[{type:"equal|add|remove", text:"..."}]} where additions/deletions are changed character counts (or line counts — state which in the DTO field name/comments).

### 3. Permissions (AclService.roleFor(docId, username))
- list versions and diff: OWNER, EDITOR, VIEWER all allowed.
- create version and restore: OWNER, EDITOR only; VIEWER -> 403.
- every endpoint: missing/invalid token -> 401; user with no role -> 403. Restore of a non-existent versionNo -> 404 or 400 (choose one, document it).

### 4. Restore algorithm (must be append-only and minimal)
1. Before changing anything, automatically create a version of the CURRENT state with label "pre-restore checkpoint" and created_by = the restoring user (so the restore is itself reversible). This is newVersionNo in the response.
2. Replay op_log to a fresh RgaDocument (server replica).
3. Take the current visible sequence (CharId + char, via visibleSequence()) and the target version's text. Compute a longest-common-subsequence between the current char sequence and the target char sequence.
4. Emit operations, left to right over the target text, maintaining `lastId` (the CharId a new char will be inserted after):
   - if the next target char is part of the LCS match with a current char C -> lastId = C's CharId, no operation (C is kept).
   - else -> emit INSERT(value=targetChar, refId=lastId), with a NEW CharId whose lamport is strictly greater than every lamport already seen (start from replica.lamportClock()+1 and increment per new char; siteId = the restoring user or a fixed restore site id — make it unique per restore, e.g. "restore-" + username + "-" + versionNo, and document it), then lastId = the new CharId.
   - for every CURRENT visible char NOT in the LCS -> emit DELETE(targetId = that char's CharId).
   - A correct, simpler alternative is allowed IF LCS proves too error-prone: delete every current visible char then insert the whole target text. This still yields correct content, but your report MUST say you took this path, and the CharId-preservation test in 5.1 is then replaced by "content matches + history append-only".
5. Persist the emitted operations in order via OpLogRepository.save (append-only). Then, if a live room exists for docId, apply the SAME operations to it and broadcast them through the RoomManager method you added, so live editors see the restore without reconnecting.
6. The final replayed content of the document MUST equal the target version's content exactly.

### 5. Acceptance tests (bash mvn17.sh test; total must be > 121)
New tests MUST cover:
1. create version -> list versions shows it (newest first) with correct version_no sequence.
2. restore to an older version -> replayed content equals that version's content; op_log row count strictly increased (history NOT rewritten); the automatic pre-restore checkpoint version exists.
3. restore is reversible: after restoring to v1 you can restore to the pre-restore checkpoint and get the pre-restore content back.
4. CharId preservation (only if you implemented LCS): a character common to both versions still has its ORIGINAL CharId visible after restore (check via RgaDocument.isVisible). If you chose the delete-all/reinsert alternative, replace this with an assertion that content matches and op_log only grew.
5. diff: from an older to a newer version reports the expected added/removed content; `to=current` works.
6. permissions: VIEWER create/restore -> 403; VIEWER list/diff -> allowed; invalid token 401; no role 403.
7. live room consistency: with a room holding sessions, after restore the room's replica content equals the target version content (assert through whatever the RoomManager method exposes, or via the room's content()).

Also paste REAL output of `bash mvn17.sh test` (Tests run summary + BUILD SUCCESS) and of at least the restore-related tests.

## Hard constraints
- Append-only: never DELETE or UPDATE op_log rows; never DROP doc_version rows.
- Do NOT git commit. Do NOT touch the frontend.
- If an existing test breaks because of your changes, fix the CAUSE, not by deleting assertions; explain any test change in your report.
