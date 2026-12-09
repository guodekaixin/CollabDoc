# WO-13 Work Order: Presence & Cursor Awareness Backend

Working directory: C:/My Project/tentative/CollabDoc

## Goal
Implement the online-presence and cursor-awareness backend for CollabDoc: who is editing a document right now, and where each collaborator's cursor is. Ephemeral, in-memory, room-scoped state only; nothing is persisted. Frontend is NOT touched in this work order.

## Reference code (read these first)
- src/main/java/com/collabdoc/gateway/DocWebSocketHandler.java  (message dispatch in handleTextMessage, join in afterConnectionEstablished, leave in afterConnectionClosed)
- src/main/java/com/collabdoc/gateway/Room.java                 (sessions() -> Set<WebSocketSession>, broadcast(payload, sender), sessionCount())
- src/main/java/com/collabdoc/gateway/RoomManager.java         (room(docId) is package-private; join/leave)
- src/main/java/com/collabdoc/gateway/DocIdHandshakeInterceptor.java (USERNAME_ATTRIBUTE = "username")
- src/main/java/com/collabdoc/auth/DocRole.java

## Scope
- ADD a new package com.collabdoc.awareness with: a Presence model, a Cursor model, an AwarenessService, and if useful a small message DTO.
- MODIFY DocWebSocketHandler.java ONLY to: (a) dispatch the new AWARENESS_UPDATE message type BEFORE the Operation parsing path, (b) on connection established send the new joiner a full awareness snapshot, (c) on connection closed remove that session's presence and broadcast the updated list. Keep all existing CRDT / SYNC / VIEWER-write logic intact.
- ADD tests under src/test/java/com/collabdoc/awareness/ and/or gateway/.
- DO NOT touch any frontend file, CRDT algorithm, DocumentStore, schema.sql, comment/ package, or any other existing Java file.

## Wire protocol (implement EXACTLY these names)
1. Client -> server: {"type":"AWARENESS_UPDATE","cursor":{"lamport":N,"siteId":"S"},"selectionEnd":{"lamport":M,"siteId":"T"}}
   - cursor and selectionEnd are OPTIONAL/nullable. Either may be absent. A message with both null is a heartbeat (refreshes lastActive only).
   - This message is NOT a document mutation: a VIEWER may send it (presence must work for read-only collaborators). Add it to the read-only allowlist alongside HANDSHAKE and SYNC.
2. Server -> the newly joined session, sent right after WELCOME: {"type":"AWARENESS_SNAPSHOT","users":[...]}
3. Server -> all OTHER sessions in the room when someone joins, updates or leaves: {"type":"AWARENESS","users":[...]}
   - The users array is ALWAYS the full current list for that document, so clients need no diff logic.
   - Each user entry: {"username":"...", "cursor":{...}|null, "selectionEnd":{...}|null, "lastActive":<epoch millis>}
   - A user is removed from the list when their WebSocket closes.
   - Use the username from the session attribute USERNAME_ATTRIBUTE; for sessions that have none (unit tests), fall back to a stable label derived from the session id.

## Requirements
1. AwarenessService keeps state per document: docId -> (sessionId -> Presence). Use ConcurrentHashMap; all access thread-safe. Presence is ephemeral; do NOT write to MySQL/H2 and do NOT add schema.sql changes.
2. Presence lifecycle:
   - join(docId, session): register an entry with username + empty cursor.
   - update(docId, session, cursor, selectionEnd): refresh fields + lastActive = System.currentTimeMillis().
   - leave(docId, session): remove the entry.
   - snapshot(docId): return the full list for the room (stable order, e.g. by username then session id, so tests are deterministic).
3. Throttling: awareness updates are high-frequency. Apply a minimum broadcast interval (e.g. 100ms) per document for UPDATE-driven broadcasts; state must still be updated on every message. JOIN and LEAVE broadcasts are never throttled (must be immediate so presence stays correct). Decide where the throttle lives (service returns a boolean "shouldBroadcast", or handler decides) and document your choice in code comments.
4. Cursor coordinates use CharId {lamport, siteId} exactly as defined in crdt/CharId.java. Do not invent a different wire shape.
5. Malformed AWARENESS_UPDATE (bad JSON, wrong types) must send {"type":"ERROR","message":...} to that session and must NOT disconnect it or corrupt state.
6. Do not leak presence across documents: two separate docId rooms must have independent user lists.

## Acceptance
1. `bash mvn17.sh test` -> all tests pass, total > 104. New tests MUST cover at least:
   - join/snapshot/update/leave state transitions (unit level)
   - throttling: two rapid updates within the interval produce one broadcast, state still reflects the latest cursor
   - malformed AWARENESS_UPDATE sends ERROR and keeps the session alive
   - VIEWER can send AWARENESS_UPDATE (not rejected as a write)
2. Paste the real test output (Tests run summary + BUILD SUCCESS line).

Before reporting: run the acceptance command and paste REAL output. Do not only describe what you changed. Do NOT git commit. Do NOT touch the frontend.
