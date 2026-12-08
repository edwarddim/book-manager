# =====================================================================
# Dockerfile for the Spring Boot API (book-manager/app)
#
# This is a MULTI-STAGE build: two FROM lines = two stages.
#   Stage 1 ("build") has the full JDK and compiles the code into a jar.
#   Stage 2 is the image that actually runs. It gets ONLY the jar,
#   so the final image has no compiler, no Maven and no source code.
#
# Build it:  docker build -t book-manager-api .     (run from app/)
# Compose builds it for you via "build: ./app" in docker-compose.yml.
# =====================================================================


# ---------- Stage 1: build the jar ----------

# Start from Eclipse Temurin (an OpenJDK distribution) with the full
# Java 21 JDK, matching <java.version>21</java.version> in pom.xml.
# "AS build" names this stage so stage 2 can copy files out of it.
FROM eclipse-temurin:21-jdk AS build

# Set the working folder INSIDE the image (created if it doesn't exist).
# Every COPY/RUN below happens relative to /src. This plays the role of
# your app/ folder, so source code ends up at /src/src/main/java/...
WORKDIR /src

# Copy the Maven wrapper script and its config (.mvn/wrapper/ pins
# Maven 3.10.1), so the build uses the same Maven as your laptop
# without Maven being installed in the image.
COPY mvnw .
COPY .mvn .mvn

RUN sed -i 's/\r$//' mvnw && chmod +x mvnw

# Copy the build definition: dependencies, Spring Boot version, plugins.
COPY pom.xml .

# Copy the application source code (main code and tests).
COPY src ./src

# Compile and package the app into an executable jar in /src/target/.
#   -B           batch mode: no interactive prompts or progress bars,
#                cleaner logs (useful in Jenkins too)
#   package      compile -> test -> package lifecycle, ending in a jar
#   -DskipTests  skip tests: contextLoads needs a live Postgres, which
#                doesn't exist while the image is being built
# This step downloads every dependency from Maven Central, so it is the
# slowest line in the file.
RUN ./mvnw -B package -DskipTests


# ---------- Stage 2: run the jar ----------

# A fresh, much smaller base image: just the Java 21 RUNTIME (JRE, no
# compiler) on Alpine Linux, a very small Linux distribution.
# Nothing from stage 1 carries over unless it is copied explicitly.
FROM eclipse-temurin:21-jre-alpine

# Working folder for the running app.
WORKDIR /app

# Pull the built jar out of the "build" stage and rename it app.jar.
# Spring Boot produces app-0.0.1-SNAPSHOT.jar (runnable) plus a
# *.jar.original, so the *.jar wildcard matches exactly one file.
COPY --from=build /src/target/*.jar app.jar

# Documents that the app listens on 8080 (Spring Boot's default port).
# It does NOT publish the port: that's "ports: 8080:8080" in compose
# or "-p 8080:8080" on docker run.
EXPOSE 8080

# The command that runs when a container starts. The JSON array
# ("exec form") makes java the main process, so Ctrl+C and
# "docker stop" signals reach Spring Boot and it shuts down cleanly.
ENTRYPOINT ["java", "-jar", "app.jar"]
