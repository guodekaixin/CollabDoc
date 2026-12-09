package com.collabdoc.version;

/**
 * Outcome of restoring a version.
 *
 * @param restoredVersionNo the version that became the document's content
 * @param appendedOperations how many CRDT operations the restore appended to
 *        {@code op_log} (the restore never rewrites or deletes existing rows)
 * @param newVersionNo the "pre-restore checkpoint" version created from the
 *        state that was replaced, so the restore can be undone by restoring
 *        this version number; {@code 0} when the caller disabled the checkpoint
 */
public record RestoreResult(
        int restoredVersionNo,
        int appendedOperations,
        int newVersionNo) {
}
