package com.collabdoc.metrics;

import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * End-to-end regression test for the WO-7 metric-exposure bug.
 *
 * <p>The unit-level {@link CollabMetricsTest} passes a {@code SimpleMeterRegistry}
 * directly into the constructor, so it could not catch the real defect: Spring
 * was instantiating {@code CollabMetrics} through its private no-argument
 * constructor and the custom meters never reached the registry that backs
 * {@code /actuator/prometheus}.  This test boots the full application context
 * and scrapes the actual endpoint, which is exactly what the deployment does.</p>
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class PrometheusMetricsEndpointTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private MeterRegistry registry;

    @Test
    void injectedRegistryIsThePrometheusRegistry() {
        // A SimpleMeterRegistry/empty composite here would also explain meters
        // missing from the scrape, so pin the type as part of the contract.
        assertInstanceOf(PrometheusMeterRegistry.class, registry);
    }

    @Test
    void prometheusEndpointExposesCollabMeters() throws Exception {
        MvcResult result = mockMvc.perform(get("/actuator/prometheus"))
                .andExpect(status().isOk())
                .andReturn();
        String body = result.getResponse().getContentAsString();

        String prefix = CollabMetrics.PREFIX;
        // Micrometer renders dots as underscores; a Timer named
        // "<prefix>.merge.duration" becomes "<prefix>_merge_duration_seconds"
        // with _count/_sum/_max suffixes.  A counter named
        // "<prefix>.operations.total" may render as "..._operations_total" or
        // "..._operations_total_total"; both contain the asserted fragment.
        assertTrue(body.contains(prefix + "_websocket_connections"),
                () -> "websocket connections gauge missing from /actuator/prometheus:\n" + body);
        assertTrue(body.contains(prefix + "_rooms_active"),
                () -> "active rooms gauge missing from /actuator/prometheus:\n" + body);
        assertTrue(body.contains(prefix + "_operations_total"),
                () -> "operations counter missing from /actuator/prometheus:\n" + body);
        assertTrue(body.contains(prefix + "_merge_duration_seconds"),
                () -> "merge timer missing from /actuator/prometheus:\n" + body);
    }
}
