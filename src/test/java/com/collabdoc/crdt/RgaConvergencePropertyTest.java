package com.collabdoc.crdt;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

import net.jqwik.api.ForAll;
import net.jqwik.api.Property;
import net.jqwik.api.constraints.LongRange;

/**
 * Property-based convergence test: the same set of concurrent operations is
 * delivered to three replicas in three different orders. RGA must converge to
 * exactly the same content on every replica.
 */
class RgaConvergencePropertyTest {

    private static final String[] SITES = {"site-A", "site-B", "site-C"};

    @Property(tries = 200)
    void replicasConvergeRegardlessOfDeliveryOrder(
            @ForAll @LongRange(min = 0, max = 1_000_000_000L) long seed) {

        Scenario scenario = generate(seed);
        int insertCount = (int) scenario.operations().stream()
                .filter(operation -> operation.type() == OpType.INSERT)
                .count();

        RgaDocument first = replay("site-A", shuffle(scenario.operations(), seed * 31 + 1));
        RgaDocument second = replay("site-B", shuffle(scenario.operations(), seed * 37 + 2));
        RgaDocument third = replay("site-C", shuffle(scenario.operations(), seed * 41 + 3));

        assertThat(first.content()).isEqualTo(second.content());
        assertThat(second.content()).isEqualTo(third.content());
        assertThat(first.visibleChars()).isEqualTo(second.visibleChars());
        assertThat(second.visibleChars()).isEqualTo(third.visibleChars());

        for (RgaDocument replica : List.of(first, second, third)) {
            assertThat(replica.totalChars()).isEqualTo(insertCount);
            assertThat(replica.pendingOperationCount()).isZero();
        }
    }

    private static RgaDocument replay(String siteId, List<Operation> operations) {
        RgaDocument document = new RgaDocument(siteId);
        operations.forEach(document::applyRemote);
        return document;
    }

    private static List<Operation> shuffle(List<Operation> operations, long seed) {
        List<Operation> copy = new ArrayList<>(operations);
        Collections.shuffle(copy, new Random(seed));
        return copy;
    }

    /**
     * Builds a random operation history. Each operation is attributed to one
     * of the three sites, and its Lamport timestamp is advanced past the
     * reference it observes. Identifiers are globally unique, and a character
     * always has a greater timestamp than its reference.
     */
    private static Scenario generate(long seed) {
        Random random = new Random(seed);
        int operationCount = 20 + random.nextInt(41);

        Map<String, Long> clocks = new HashMap<>();
        for (String site : SITES) {
            clocks.put(site, 0L);
        }

        List<CharId> knownIds = new ArrayList<>();
        List<Operation> operations = new ArrayList<>();
        boolean hasDelete = false;

        for (int i = 0; i < operationCount; i++) {
            String site = SITES[random.nextInt(SITES.length)];

            // A DELETE needs an existing target, so with no known identifiers an
            // INSERT is the only legal operation.
            boolean insert;
            if (knownIds.isEmpty()) {
                insert = true;
            } else {
                // Guarantee at least one deletion so every scenario exercises tombstones.
                boolean lastChanceForDelete = i == operationCount - 1 && !hasDelete;
                insert = !lastChanceForDelete && random.nextInt(100) < 70;
            }

            if (insert) {
                // The first character has no anchor, and an empty history offers
                // no valid reference to pick from.
                CharId refId = (knownIds.isEmpty() || random.nextInt(100) < 15)
                        ? null
                        : knownIds.get(random.nextInt(knownIds.size()));

                long clock = clocks.get(site);
                if (refId != null) {
                    clock = Math.max(clock, refId.lamport());
                }
                clock++;
                clocks.put(site, clock);

                CharId targetId = new CharId(clock, site);
                char value = (char) ('a' + random.nextInt(26));
                operations.add(Operation.insert(targetId, refId, value));
                knownIds.add(targetId);
            } else {
                CharId targetId = knownIds.get(random.nextInt(knownIds.size()));
                clocks.merge(site, targetId.lamport(), Math::max);
                operations.add(Operation.delete(targetId));
                hasDelete = true;
            }
        }

        return new Scenario(List.copyOf(operations));
    }

    private record Scenario(List<Operation> operations) {
    }
}
