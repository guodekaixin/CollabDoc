package com.collabdoc.crdt;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class RgaDocumentTest {

    @Test
    void localInsertPreservesDocumentOrder() {
        RgaDocument document = new RgaDocument("site-A");

        CharId h = document.localInsert('H', null);
        CharId e = document.localInsert('e', h);
        CharId l1 = document.localInsert('l', e);
        CharId l2 = document.localInsert('l', l1);
        document.localInsert('o', l2);

        assertThat(document.content()).isEqualTo("Hello");
        assertThat(document.visibleChars()).isEqualTo(5);
        assertThat(document.totalChars()).isEqualTo(5);
    }

    @Test
    void localDeleteRemovesCharacterFromContentButKeepsTombstone() {
        RgaDocument document = new RgaDocument("site-A");

        CharId a = document.localInsert('a', null);
        CharId b = document.localInsert('b', a);
        CharId c = document.localInsert('c', b);

        document.localDelete(b);

        assertThat(document.content()).isEqualTo("ac");
        assertThat(document.visibleChars()).isEqualTo(2);
        // The tombstone remains as a structural anchor.
        assertThat(document.totalChars()).isEqualTo(3);

        // Deleting twice is idempotent.
        document.localDelete(b);
        assertThat(document.content()).isEqualTo("ac");

        CharId x = document.localInsert('x', b);
        assertThat(x.compareTo(c)).isGreaterThan(0);
        assertThat(document.content()).isEqualTo("axc");
    }

    @Test
    void outOfOrderRemoteInsertIsBufferedUntilItsReferenceArrives() {
        RgaDocument document = new RgaDocument("site-B");
        CharId a = new CharId(1, "site-A");
        CharId b = new CharId(2, "site-A");

        document.applyRemote(Operation.insert(b, a, 'b'));

        assertThat(document.content()).isEmpty();
        assertThat(document.pendingOperationCount()).isEqualTo(1);

        document.applyRemote(Operation.insert(a, null, 'a'));

        assertThat(document.content()).isEqualTo("ab");
        assertThat(document.pendingOperationCount()).isZero();
    }
}
