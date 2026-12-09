package com.collabdoc;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * Entry point of the CollabDoc collaborative editing service.
 */
@SpringBootApplication
public class CollabDocApplication {

    public static void main(String[] args) {
        SpringApplication.run(CollabDocApplication.class, args);
    }
}
