# ---------------------------------------------------------------------------
# Build stage.  mvn17.sh hard-codes the maintainer's local JDK/Maven paths, so
# it cannot run inside the image; Maven is installed here instead and uses the
# image's JDK 17.
# ---------------------------------------------------------------------------
FROM eclipse-temurin:17-jdk AS build

WORKDIR /workspace

RUN apt-get update \
    && apt-get install -y --no-install-recommends maven \
    && rm -rf /var/lib/apt/lists/*

# Resolve dependencies first so source edits do not re-download the world.
COPY pom.xml ./
RUN mvn -B -ntp -DskipTests dependency:go-offline

COPY src ./src
RUN mvn -B -ntp -DskipTests package

# ---------------------------------------------------------------------------
# Runtime stage: JRE only.
# ---------------------------------------------------------------------------
FROM eclipse-temurin:17-jre AS runtime

WORKDIR /app

COPY --from=build /workspace/target/*.jar /app/app.jar

EXPOSE 8080

ENTRYPOINT ["java", "-jar", "/app/app.jar"]
