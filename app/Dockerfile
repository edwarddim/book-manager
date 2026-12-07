FROM eclipse-temurin:21-jdk AS build
WORKDIR /src

COPY mvnw .
COPY .mvn .mvn
COPY pom.xml .
COPY pom.xml .
COPY src ./src
RUN ./mvnw -B package -DskipTests


FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=build /src/target/*.jar app.jar
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]
