/**
 * Browser-side RGA (Replicated Growable Array) CRDT, pure JavaScript.
 *
 * This file is a strict counterpart of the Java class
 * com.collabdoc.crdt.RgaDocument (see src/main/java/com/collabdoc/crdt/).
 *
 * Data model
 * ----------
 * - CharId: { lamport: number, siteId: string }
 *   Total order: first compare the numeric Lamport timestamp, then compare
 *   siteId lexicographically. This is exactly Java CharId.compareTo.
 * - Character node: { id, value, refId, tombstone }
 *   The document stores all nodes in `sequence` (including tombstones) and
 *   indexes them by `idKey = lamport + "|" + siteId` in `nodesById`.
 * - A deletion only sets `tombstone = true`; the node is never physically
 *   removed, because it can still serve as an insertion anchor.
 *
 * RGA insertion rule (same as Java RgaDocument.insertionIndex)
 * ------------------------------------------------------------
 * To insert a new node with id `newId` after `refId`:
 *   1. Start at refId's index + 1 (or at index 0 when refId is null).
 *   2. While the node at the current index has an id greater than `newId`,
 *      skip it. Skipping a sibling also skips that sibling's entire subtree,
 *      because every child has a greater Lamport timestamp than its parent.
 *   3. Stop at the first node whose id is less than or equal to `newId`, and
 *      insert there.
 * Consequently, siblings sharing the same reference are kept in descending
 * CharId order. This is the same RGA rule implemented by the Java version.
 *
 * Remote operations are applied through applyRemote(op), where
 * op = { type: "INSERT" | "DELETE", targetId, refId, value }. INSERT is
 * idempotent. If an INSERT's refId (or a DELETE's targetId) has not arrived
 * yet, the operation is buffered in `pending`; after every successful apply,
 * pending operations are retried until no further progress can be made.
 * The Lamport clock is advanced with
 * max(localClock, targetId.lamport, refId?.lamport), matching Java observe().
 */

(function (root, factory) {
  'use strict';

  const RgaDocument = factory();

  // CommonJS / Node (also enables `require('./crdt.js')` in the smoke test).
  if (typeof module === 'object' && module.exports) {
    module.exports = RgaDocument;
  }

  // Browser classic script: exposes window.RgaDocument.
  if (root) {
    root.RgaDocument = RgaDocument;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Total order over CharIds: Lamport timestamp first, then siteId
   * lexicographically. Equivalent to Java CharId.compareTo.
   *
   * @param {{lamport: number, siteId: string}} a
   * @param {{lamport: number, siteId: string}} b
   * @returns {number} negative, zero, or positive
   */
  function compare(a, b) {
    if (a.lamport !== b.lamport) {
      return a.lamport < b.lamport ? -1 : 1;
    }
    if (a.siteId === b.siteId) {
      return 0;
    }
    return a.siteId < b.siteId ? -1 : 1;
  }

  /**
   * Map key used for the node index. The format is specified as
   * `lamport + "|" + siteId`.
   */
  function idKey(id) {
    return id.lamport + '|' + id.siteId;
  }

  function describeId(id) {
    return '{lamport=' + id.lamport + ', siteId=' + id.siteId + '}';
  }

  class RgaDocument {
    /**
     * @param {string} siteId this replica's site identifier
     * @param {Array<object>} [existingOps] optional operation history to replay,
     *        in array order, through applyRemote()
     */
    constructor(siteId, existingOps) {
      if (siteId === null || siteId === undefined) {
        throw new TypeError('siteId is required');
      }

      this.siteId = siteId;
      this.lamportClock = 0;
      this.sequence = [];
      this.nodesById = new Map();
      this.pending = [];

      if (existingOps !== null && existingOps !== undefined) {
        if (!Array.isArray(existingOps)) {
          throw new TypeError('existingOps must be an array');
        }
        for (const op of existingOps) {
          this.applyRemote(op);
        }
      }
    }

    /**
     * Static access to the CharId comparator. Equivalent to Java
     * CharId.compareTo(a, b).
     */
    static compare(a, b) {
      return compare(a, b);
    }

    /**
     * Inserts a locally generated character after refId.
     *
     * Lamport timestamp: max(localClock, refId ? refId.lamport : 0) + 1.
     * The insertion index follows the same RGA rule as the Java version.
     *
     * @param {string} value character to insert
     * @param {{lamport: number, siteId: string}|null} refId preceding
     *        character, or null to insert at the document root
     * @returns {{lamport: number, siteId: string}} the new character id
     */
    localInsert(value, refId) {
      if (refId !== null && refId !== undefined &&
          !this.nodesById.has(idKey(refId))) {
        throw new Error('Unknown reference character: ' + describeId(refId));
      }

      if (refId !== null && refId !== undefined) {
        this.lamportClock = Math.max(this.lamportClock, refId.lamport);
      }

      const id = { lamport: ++this.lamportClock, siteId: this.siteId };
      this.insertNode(id, value, refId === undefined ? null : refId);
      this.applyPending();
      return id;
    }

    /**
     * Marks a locally known character as deleted without physically removing
     * it. Repeated deletion of the same id is idempotent.
     */
    localDelete(targetId) {
      if (targetId === null || targetId === undefined) {
        throw new TypeError('targetId is required');
      }
      const node = this.nodesById.get(idKey(targetId));
      if (!node) {
        throw new Error('Unknown character: ' + describeId(targetId));
      }
      node.tombstone = true;
    }

    /**
     * Merges an operation received from another replica.
     *
     * op = {
     *   type: "INSERT" | "DELETE",
     *   targetId: CharId,
     *   refId: CharId | null,
     *   value: string
     * }
     *
     * Delivery may be out of order and duplicated. An INSERT whose refId is
     * missing, or a DELETE whose targetId is missing, is queued in `pending`.
     */
    applyRemote(op) {
      if (op === null || op === undefined) {
        throw new TypeError('op is required');
      }
      if (op.targetId === null || op.targetId === undefined) {
        throw new TypeError('op.targetId is required');
      }

      this.observe(op);

      if (this.tryApply(op)) {
        this.applyPending();
      } else {
        this.pending.push(op);
      }
    }

    /**
     * Returns all non-tombstoned characters in document order.
     */
    content() {
      let result = '';
      for (const node of this.sequence) {
        if (!node.tombstone) {
          result += node.value;
        }
      }
      return result;
    }

    /**
     * Number of currently visible (non-tombstoned) characters.
     */
    visibleChars() {
      let count = 0;
      for (const node of this.sequence) {
        if (!node.tombstone) {
          count++;
        }
      }
      return count;
    }

    /**
     * Number of stored characters, including tombstones. Diagnostics only.
     */
    totalChars() {
      return this.sequence.length;
    }

    /**
     * Number of received operations still waiting for a missing reference or
     * target. Diagnostics only.
     */
    pendingCount() {
      return this.pending.length;
    }

    /**
     * Advances the local Lamport clock using an incoming operation:
     * max(localClock, targetId.lamport, refId?.lamport). Same as Java observe().
     */
    observe(op) {
      this.lamportClock = Math.max(this.lamportClock, op.targetId.lamport);
      if (op.refId !== null && op.refId !== undefined) {
        this.lamportClock = Math.max(this.lamportClock, op.refId.lamport);
      }
    }

    tryApply(op) {
      if (op.type === 'INSERT') {
        return this.tryApplyInsert(op);
      }
      if (op.type === 'DELETE') {
        return this.tryApplyDelete(op);
      }
      throw new Error('Unknown operation type: ' + op.type);
    }

    tryApplyInsert(op) {
      // Idempotency: the same INSERT delivered twice changes nothing.
      if (this.nodesById.has(idKey(op.targetId))) {
        return true;
      }
      if (op.refId !== null && op.refId !== undefined &&
          !this.nodesById.has(idKey(op.refId))) {
        return false;
      }
      this.insertNode(op.targetId, op.value,
          op.refId === undefined ? null : op.refId);
      return true;
    }

    tryApplyDelete(op) {
      const node = this.nodesById.get(idKey(op.targetId));
      if (!node) {
        return false;
      }
      node.tombstone = true;
      return true;
    }

    /**
     * Retries all pending operations repeatedly until a full pass makes no
     * progress. Same algorithm as Java RgaDocument.applyPending().
     */
    applyPending() {
      let progressed = true;
      while (progressed) {
        progressed = false;
        for (let i = 0; i < this.pending.length;) {
          if (this.tryApply(this.pending[i])) {
            this.pending.splice(i, 1);
            progressed = true;
          } else {
            i++;
          }
        }
      }
    }

    insertNode(id, value, refId) {
      const node = { id, value, refId, tombstone: false };
      const index = this.insertionIndex(refId, id);
      this.sequence.splice(index, 0, node);
      this.nodesById.set(idKey(id), node);
    }

    /**
     * Java RgaDocument.insertionIndex equivalent:
     * start after refId (or at 0), then skip ids greater than newId.
     */
    insertionIndex(refId, newId) {
      let index = (refId === null || refId === undefined)
          ? 0
          : this.indexOf(refId) + 1;
      while (index < this.sequence.length &&
             compare(this.sequence[index].id, newId) > 0) {
        index++;
      }
      return index;
    }

    indexOf(id) {
      const key = idKey(id);
      for (let i = 0; i < this.sequence.length; i++) {
        if (idKey(this.sequence[i].id) === key) {
          return i;
        }
      }
      throw new Error('Character missing from sequence: ' + describeId(id));
    }
  }

  return RgaDocument;
});

/*
 * Usage
 * -----
 * Browser classic script:
 *   <script src="/crdt.js"></script>
 *   const doc = new window.RgaDocument('site-A');
 *   const a = doc.localInsert('a', null);
 *   const b = doc.localInsert('b', a);       // ids are {lamport, siteId}
 *   doc.localDelete(a);                       // tombstone, not physical removal
 *   console.log(doc.content());               // "b"
 *
 * Node (CommonJS):
 *   const RgaDocument = require('./crdt.js');
 *   const doc = new RgaDocument('site-A');
 *
 * Replaying history:
 *   const doc = new RgaDocument('site-A', existingOps);
 *   // existingOps are applied in array order through applyRemote().
 *
 * CharId comparison (total order):
 *   RgaDocument.compare({lamport: 1, siteId: 'site-A'},
 *                       {lamport: 1, siteId: 'site-B'})  // < 0
 *
 * Diagnostics: content(), visibleChars(), totalChars(), pendingCount().
 */
