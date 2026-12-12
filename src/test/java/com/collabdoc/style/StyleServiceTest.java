package com.collabdoc.style;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * Last-writer-wins semantics of the style table against embedded H2.
 */
@SpringBootTest
@ActiveProfiles("test")
class StyleServiceTest {

    private static final String DOC = "doc-style-service";
    private static final String TARGET_SITE = "alice";
    private static final long TARGET_LAMPORT = 1L;

    @Autowired
    private StyleService styleService;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void cleanDatabase() {
        jdbcTemplate.update("DELETE FROM char_style");
    }

    @Test
    void higherLamportWinsRegardlessOfSiteId() {
        styleService.apply(op("bold", "true", 10L, "zzz"));
        styleService.apply(op("bold", "false", 9L, "aaa"));

        assertEquals("true", effective().get("bold"),
                "an older write must not overwrite the smaller Lamport");

        styleService.apply(op("bold", "false", 11L, "aaa"));

        assertEquals("false", effective().get("bold"));
    }

    @Test
    void equalLamportIsBrokenByTheLexicographicallyLargerSiteId() {
        styleService.apply(op("italic", "true", 7L, "alice"));
        styleService.apply(op("italic", "false", 7L, "bob"));

        assertEquals("false", effective().get("italic"), "bob > alice");

        // The losing direction must be a no-op, not a revert.
        styleService.apply(op("italic", "true", 7L, "alice"));

        assertEquals("false", effective().get("italic"));
        assertEquals("bob", stylesFor("italic").get(0).siteId());
    }

    @Test
    void differentAttributesOfTheSameCharacterDoNotOverwriteEachOther() {
        styleService.apply(op("bold", "true", 1L, "alice"));
        styleService.apply(op("italic", "true", 2L, "alice"));
        styleService.apply(op("paragraph.align", "center", 3L, "alice"));

        Map<String, String> effective = effective();
        assertEquals(3, effective.size());
        assertEquals("true", effective.get("bold"));
        assertEquals("true", effective.get("italic"));
        assertEquals("center", effective.get("paragraph.align"));
        assertEquals(3, styleService.styles(DOC).size());
    }

    @Test
    void effectiveForContainsOnlyTheWinningValuePerAttribute() {
        styleService.apply(op("bold", "true", 5L, "bob"));
        styleService.apply(op("bold", "false", 5L, "alice"));
        styleService.apply(op("italic", "true", 1L, "alice"));

        Map<String, String> effective = effective();

        assertEquals(Map.of("bold", "true", "italic", "true"), effective);
        assertFalse(effective.containsKey("underline"));

        // A different character has its own, empty style.
        assertTrue(styleService.effectiveFor(DOC, 2L, TARGET_SITE).isEmpty());
    }

    @Test
    void stylesAreScopedToTheirDocument() {
        styleService.apply(op("bold", "true", 1L, "alice"));
        styleService.apply(new StyleOp("other-doc", TARGET_LAMPORT, TARGET_SITE,
                "bold", "false", 2L, "alice"));

        assertEquals(1, styleService.styles(DOC).size());
        assertEquals("true", effective().get("bold"));
        assertEquals("false", styleService.effectiveFor("other-doc", TARGET_LAMPORT,
                TARGET_SITE).get("bold"));
    }

    @Test
    void boundaryValuesAreAccepted() {
        styleService.apply(op("fontSize", "8", 1L, "alice"));
        styleService.apply(op("fontSize", "72", 2L, "alice"));
        styleService.apply(op("paragraph.indent", "0", 3L, "alice"));
        styleService.apply(op("paragraph.indent", "10", 4L, "alice"));
        styleService.apply(op("paragraph.spaceBefore", "100", 5L, "alice"));
        styleService.apply(op("paragraph.lineHeight", "1", 6L, "alice"));
        styleService.apply(op("paragraph.lineHeight", "3", 7L, "alice"));
        styleService.apply(op("color", "#a1B2c3", 8L, "alice"));

        assertEquals("72", effective().get("fontSize"));
        assertEquals("10", effective().get("paragraph.indent"));
        assertEquals("#a1B2c3", effective().get("color"));
    }

    @Test
    void unknownAttributeIsRejected() {
        StyleValidationException error = assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("blink", "true", 1L, "alice")));

        assertTrue(error.getMessage().contains("blink"), error.getMessage());
        assertTrue(styleService.styles(DOC).isEmpty());
    }

    @Test
    void booleanAttributeAcceptsOnlyTrueOrFalse() {
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("bold", "yes", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("underline", "1", 1L, "alice")));
    }

    @Test
    void numericAndEnumeratedValuesAreRangeChecked() {
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("fontSize", "7", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("fontSize", "73", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("fontSize", "large", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("color", "red", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("color", "#12345", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("paragraph.align", "middle", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("paragraph.indent", "11", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("paragraph.spaceAfter", "101", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("paragraph.lineHeight", "3.5", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("bold", "x".repeat(StyleOp.MAX_VALUE_LENGTH + 1),
                        1L, "alice")));

        assertTrue(styleService.styles(DOC).isEmpty());
    }

    @Test
    void blankValuesAndMissingAddressesAreRejected() {
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(op("bold", "   ", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(new StyleOp(DOC, TARGET_LAMPORT, " ",
                        "bold", "true", 1L, "alice")));
        assertThrows(StyleValidationException.class,
                () -> styleService.apply(new StyleOp(DOC, TARGET_LAMPORT, TARGET_SITE,
                        "bold", "true", 1L, " ")));
    }

    private Map<String, String> effective() {
        return styleService.effectiveFor(DOC, TARGET_LAMPORT, TARGET_SITE);
    }

    private List<StyleOp> stylesFor(String attr) {
        List<StyleOp> matching = styleService.styles(DOC).stream()
                .filter(style -> style.attr().equals(attr))
                .toList();
        assertEquals(1, matching.size());
        return matching;
    }

    private static StyleOp op(String attr, String value, long lamport, String siteId) {
        return new StyleOp(DOC, TARGET_LAMPORT, TARGET_SITE, attr, value, lamport, siteId);
    }
}
