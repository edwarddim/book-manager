# Dockerizing Book Manager (Angular + Spring Boot + PostgreSQL)

This guide explains how to run the whole Book Manager app (database, API and UI) in Docker containers with a single command, and why each piece is set up the way it is. It is written for this project as it exists today:

| Part | Folder | Tech | Build tool |
|------|--------|------|------------|
| Backend API | `app/` | Spring Boot 4.1.2, Java 21 | Maven wrapper (`mvnw`, Maven 3.10.1) |
| Frontend UI | `book-manager-ui/` | Angular 22.2 | npm 11 (needs Node 22.12+) |
| Database | n/a | PostgreSQL 17 | Docker image |

---

## Table of contents

1. [Key concepts](#1-key-concepts)
2. [The target architecture](#2-the-target-architecture)
3. [Step 1: Backend Dockerfile](#3-step-1-backend-dockerfile)
4. [Step 2: Frontend Dockerfile and nginx](#4-step-2-frontend-dockerfile-and-nginx)
5. [Step 3: docker-compose.yml](#5-step-3-docker-composeyml)
6. [Step 4: .dockerignore and .env](#6-step-4-dockerignore-and-env)
7. [Step 5: Build and run](#7-step-5-build-and-run)
8. [Recommended code changes](#8-recommended-code-changes)
9. [Troubleshooting](#9-troubleshooting)
10. [Useful commands](#10-useful-commands)
11. [Next: how this feeds Jenkins and AWS](#11-next-how-this-feeds-jenkins-and-aws)

---

## 1. Key concepts

- **Image:** a sealed, read-only package that holds an app plus everything it needs to run (OS libraries, Java or nginx, your compiled code). You build it once and can run it anywhere Docker runs: your laptop, Jenkins, AWS.
- **Container:** a running instance of an image.
- **Dockerfile:** the recipe that builds an image, one instruction per line. Each instruction creates a cached *layer*, so Docker only redoes steps whose inputs changed.
- **Multi-stage build:** a Dockerfile with more than one `FROM`. The first stage has the heavy build tools (JDK + Maven, or Node + npm). The last stage copies in only the finished output, so the final image is small and holds no build tools or source code.
- **Docker Compose:** a YAML file (`docker-compose.yml`) that describes several containers and starts them together with `docker compose up`.
- **Compose network:** Compose puts all services on a private network where they reach each other **by service name** (`db`, `backend`). Inside a container, `localhost` means *that container itself*, not your laptop. This single fact explains most of the configuration below.
- **Volume:** storage that lives outside a container, so data (like your Postgres tables) survives when the container is removed.

---

## 2. The target architecture

```
                      Your browser
                           │
                http://localhost:4200
                           │
┌──────────────────────────┼─────────────── Docker Compose network ─────┐
│                          ▼                                            │
│   ┌────────────────────────────┐   /api/*   ┌──────────────────────┐  │
│   │ frontend  (nginx:alpine)   │ ─────────▶ │ backend (JRE 21)     │  │
│   │ serves Angular build       │            │ Spring Boot :8080    │  │
│   │ container port 80          │            └──────────┬───────────┘  │
│   └────────────────────────────┘                       │ JDBC         │
│                                                        ▼              │
│                                             ┌──────────────────────┐  │
│                                             │ db  (postgres:17)    │  │
│                                             │ :5432  + pgdata vol  │  │
│                                             └──────────────────────┘  │
└───────────────────────────────────────────────────────────────────────┘
```

Final layout of the project once the files are added (new files marked ★):

```
book-manager/
├── docker-compose.yml          ★
├── .env                        ★  (secrets, never committed)
├── app/
│   ├── Dockerfile              ★
│   ├── .dockerignore           ★
│   ├── mvnw, .mvn/, pom.xml, src/ ...
└── book-manager-ui/
    ├── Dockerfile              ★
    ├── .dockerignore           ★
    ├── nginx.conf              ★
    ├── package.json, angular.json, src/ ...
```

---

## 3. Step 1: Backend Dockerfile

Create `app/Dockerfile`:

```dockerfile
# ---------- Stage 1: build the jar ----------
# Full JDK image, because compiling needs javac and Maven
FROM eclipse-temurin:21-jdk AS build
WORKDIR /workspace

# Copy only the build definition first. Docker caches each step, so the
# slow dependency download reruns only when pom.xml changes, not on every code edit.
COPY mvnw .
COPY .mvn .mvn
COPY pom.xml .
# mvnw was created on Windows: strip any CRLF line endings and make it executable
RUN sed -i 's/\r$//' mvnw && chmod +x mvnw
RUN ./mvnw -B dependency:go-offline

# Now copy the source and build. Tests are skipped here because
# AppApplicationTests needs a live database (Jenkins will run tests separately).
COPY src src
RUN ./mvnw -B package -DskipTests

# ---------- Stage 2: run the jar ----------
# Smaller JRE-only image: no compiler, no Maven, no source code
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /workspace/target/*.jar app.jar
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]
```

**Why it's built this way**

- **Java 21** matches `<java.version>21</java.version>` in `pom.xml`.
- **The Maven wrapper** (`mvnw`) is used instead of a Maven image so the build uses exactly the Maven version pinned in `.mvn/wrapper/maven-wrapper.properties` (3.10.1), the same one you use locally.
- **The `sed` line:** files edited on Windows can have `\r\n` line endings. Linux then fails to run the script with a confusing `/bin/sh^M: bad interpreter` or `not found` error. Stripping `\r` avoids that.
- **`-B`** is Maven's batch mode: no interactive prompts or progress bars, cleaner logs.
- **`-DskipTests`:** the only test, `contextLoads`, starts the whole app and needs a Postgres database, which doesn't exist during an image build. Tests belong in a separate CI step (see section 11).
- **`target/*.jar`:** Spring Boot's Maven plugin produces `app-0.0.1-SNAPSHOT.jar` (runnable) and renames the thin one to `.jar.original`, so the wildcard matches exactly one file.

Build it by itself to check it works:

```bash
cd app
docker build -t book-manager-api .
```

---

## 4. Step 2: Frontend Dockerfile and nginx

In production, Angular isn't "run". `ng build` compiles it into plain HTML, JS and CSS files, and any web server can serve them. We use **nginx**, a small, fast web server.

Create `book-manager-ui/Dockerfile`:

```dockerfile
# ---------- Stage 1: build the static site ----------
# Angular 22 needs Node 22.12+; Node 24 also ships npm 11 like your project
FROM node:24-alpine AS build
WORKDIR /app

# Same caching trick: install packages before copying the source
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build
# Output lands in /app/dist/book-manager-ui/browser

# ---------- Stage 2: serve it with nginx ----------
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/book-manager-ui/browser /usr/share/nginx/html
EXPOSE 80
```

Create `book-manager-ui/nginx.conf`:

```nginx
server {
  listen 80;
  root /usr/share/nginx/html;
  index index.html;

  # Forward API calls to the backend container, found by its compose name
  location /api/ {
    proxy_pass http://backend:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
  }

  # Any other path returns index.html so Angular's router can handle it
  location / {
    try_files $uri $uri/ /index.html;
  }
}
```

**Why it's built this way**

- **`npm ci`** (not `npm install`) installs exactly what `package-lock.json` says and fails if it's out of sync with `package.json`. Builds are repeatable.
- **`npm run build`** runs `ng build`, which defaults to the `production` configuration in `angular.json` (minified, hashed file names).
- **Output path:** the `@angular/build:application` builder writes to `dist/<project-name>/browser`, which here is `dist/book-manager-ui/browser`.
- **`try_files ... /index.html`:** if a user refreshes on a route like `/books`, there's no `books` file on disk. nginx hands back `index.html` and Angular's router takes over.
- **`location /api/`:** nginx acts as a *reverse proxy*. The browser talks only to `localhost:4200`, and nginx quietly forwards API calls to `backend:8080` inside the Docker network. Because everything comes from one origin, CORS is no longer involved. This only takes effect after the code change in [section 8](#8-recommended-code-changes).

---

## 5. Step 3: docker-compose.yml

Create `docker-compose.yml` in the root `book-manager/` folder:

```yaml
services:
  db:
    image: postgres:17
    environment:
      POSTGRES_DB: bookmanager
      POSTGRES_USER: bookuser
      POSTGRES_PASSWORD: bookpass
    ports:
      - "5432:5432"          # optional: lets you connect from your laptop (pgAdmin, psql)
    volumes:
      - pgdata:/var/lib/postgresql/data   # keeps data when containers are removed
    healthcheck:             # "healthy" only once Postgres accepts connections
      test: ["CMD-SHELL", "pg_isready -U bookuser -d bookmanager"]
      interval: 5s
      timeout: 5s
      retries: 10

  backend:
    build: ./app             # uses app/Dockerfile
    environment:
      # These override application.properties. Note "db", not "localhost".
      SPRING_DATASOURCE_URL: jdbc:postgresql://db:5432/bookmanager
      SPRING_DATASOURCE_USERNAME: bookuser
      SPRING_DATASOURCE_PASSWORD: bookpass
      # Read from the .env file beside this compose file; empty if missing
      GOOGLE_BOOKS_API_KEY: ${GOOGLE_BOOKS_API_KEY:-}
    depends_on:
      db:
        condition: service_healthy   # don't start Spring until Postgres is ready
    ports:
      - "8080:8080"

  frontend:
    build: ./book-manager-ui # uses book-manager-ui/Dockerfile
    depends_on:
      - backend
    ports:
      - "4200:80"            # open http://localhost:4200, same URL as ng serve

volumes:
  pgdata:
```

**Why it's built this way**

- **Same credentials** as the `docker run` command in `GUIDE-BUILD-APP.md` (Step 3.1), so nothing in `application.properties` has to change.
- **Environment variables override properties.** Spring Boot's *relaxed binding* maps `SPRING_DATASOURCE_URL` to `spring.datasource.url`, and environment variables beat `application.properties`. Your local setup keeps working with `localhost`, while in Docker the backend uses `db`.
- **`depends_on` + `condition: service_healthy`:** a plain `depends_on` only waits for the db container to *start*, not for Postgres to be *ready*. The healthcheck runs `pg_isready` until Postgres accepts connections, so Spring doesn't crash on startup.
- **`ports: "HOST:CONTAINER"`:** `"4200:80"` means port 4200 on your laptop goes to nginx's port 80 in the container.
- **`${GOOGLE_BOOKS_API_KEY:-}`:** Compose substitutes the value from `.env`. The `:-` means "use empty if not set", so Spring always gets a value and starts even without a key (see section 8).
- **`ddl-auto=update`** in `application.properties` still creates the `books` table automatically on first startup, now inside the Dockerized Postgres.

---

## 6. Step 4: .dockerignore and .env

A `.dockerignore` works like `.gitignore` for the *build context*, the files Docker sends to the builder. Leaving out large or local-only folders makes builds faster and keeps secrets out of images.

`app/.dockerignore`:

```
target/
.idea/
.vscode/
.env
```

`book-manager-ui/.dockerignore`:

```
node_modules/
dist/
.angular/
.vscode/
```

> `node_modules` matters most: it can be hundreds of MB, and packages built for Windows can break inside a Linux container. The image runs its own `npm ci` instead.

`.env` (root `book-manager/` folder, next to `docker-compose.yml`):

```
GOOGLE_BOOKS_API_KEY=your-key-here
```

> **Never commit `.env`.** When the project becomes a Git repo, add a root `.gitignore` containing `.env`. Neither of the current `.gitignore` files lists it.

---

## 7. Step 5: Build and run

Prerequisite: **Docker Desktop** installed and running on Windows.

1. **Stop the old database container.** Your existing `book-manager-db` container (from the guide) already uses port 5432, and only one container can hold it:

   ```bash
   docker stop book-manager-db
   ```

   > Data in that old container is *not* moved to the new `pgdata` volume. You start with an empty `books` table.

2. **Build and start everything** from the `book-manager/` folder:

   ```bash
   docker compose up --build
   ```

   The first run takes several minutes while Maven and npm download dependencies. Later runs reuse the cached layers.

3. **Check it works:**
   - UI: <http://localhost:4200>
   - API: <http://localhost:8080/api/books> (should return `[]` at first)
   - DB: `docker compose exec db psql -U bookuser -d bookmanager -c "SELECT * FROM books;"`

4. **Stop it:** press `Ctrl+C`, or from another terminal:

   ```bash
   docker compose down        # stops and removes containers, keeps the pgdata volume
   docker compose down -v     # also deletes the database volume (fresh start)
   ```

---

## 8. Recommended code changes

The setup above works with the code **exactly as it is**: the Angular service calls `http://localhost:8080` from the browser, Compose publishes port 8080, and `WebConfig` allows the `http://localhost:4200` origin. These two changes make the app ready for deployment beyond your laptop.

### 8.1 Use a relative API URL in Angular

`book-manager-ui/src/app/books/book.service.ts` currently has:

```ts
private baseUrl = 'http://localhost:8080/api/books';
```

`localhost:8080` means "the API on the user's own computer", which breaks once the app is on AWS. Change it to a relative path, so the browser calls whatever host served the page:

```ts
private baseUrl = '/api/books';
```

In Docker, nginx forwards `/api/*` to the backend. To keep `ng serve` working locally, add `book-manager-ui/proxy.conf.json`:

```json
{
  "/api": {
    "target": "http://localhost:8080",
    "secure": false
  }
}
```

and point the dev server at it in `angular.json` under `architect.serve`:

```json
"serve": {
  "builder": "@angular/build:dev-server",
  "options": {
    "proxyConfig": "proxy.conf.json"
  },
  ...
}
```

With both in place, the browser never makes a cross-origin call, so the CORS config in `WebConfig.java` is only a fallback.

### 8.2 Restore the empty default for the Google Books key

`app/src/main/resources/application.properties` has:

```properties
google.books.api-key=${GOOGLE_BOOKS_API_KEY}
```

Without a `:` default, Spring **fails to start** when the variable isn't set. The guide (Step 6.2) intended:

```properties
google.books.api-key=${GOOGLE_BOOKS_API_KEY:}
```

With the default, the app starts without a key and only the search endpoint returns a clear "not configured" error. (Compose already passes an empty value, but this makes local runs and CI safer too.)

### 8.3 Optional: make DB settings explicit

Environment variables already override the datasource settings, but some people prefer to see the override points in the file:

```properties
spring.datasource.url=${SPRING_DATASOURCE_URL:jdbc:postgresql://localhost:5432/bookmanager}
spring.datasource.username=${SPRING_DATASOURCE_USERNAME:bookuser}
spring.datasource.password=${SPRING_DATASOURCE_PASSWORD:bookpass}
```

Before AWS, move the real password out of the file entirely (AWS Secrets Manager or SSM Parameter Store).

---

## 9. Troubleshooting

| Symptom | Likely cause and fix |
|---------|----------------------|
| `Bind for 0.0.0.0:5432 failed: port is already allocated` | The old `book-manager-db` container (or a local Postgres) is using 5432. Run `docker stop book-manager-db`, or remove the `ports:` line from `db` (the backend doesn't need it). |
| `./mvnw: not found` or `bad interpreter` during the backend build | Windows CRLF line endings. The `sed` line in the Dockerfile handles it; make sure it's there. |
| Backend exits with `Connection to localhost:5432 refused` | `SPRING_DATASOURCE_URL` isn't set, so it fell back to `localhost`. Check the `backend.environment` block in compose. |
| Backend exits with `Could not resolve placeholder 'GOOGLE_BOOKS_API_KEY'` | The variable isn't set and the property has no `:` default. Add `.env` or apply section 8.2. |
| UI loads but shows "Could not load books" | Open the browser dev tools Network tab. A CORS error means the page origin isn't `http://localhost:4200`. A 502 from `/api` means nginx can't reach `backend`. Check `docker compose logs backend`. |
| Refreshing a page gives nginx 404 | The `try_files` line is missing from `nginx.conf`. |
| `npm ci` fails: lock file out of sync | Run `npm install` locally to update `package-lock.json`, then rebuild. |
| Code changes don't show up | Rebuild the images: `docker compose up --build`. |

---

## 10. Useful commands

```bash
docker compose up --build -d     # build and run in the background
docker compose ps                # list running services and their health
docker compose logs -f backend   # follow one service's logs
docker compose restart backend   # restart a single service
docker compose build frontend    # rebuild a single image
docker compose exec db psql -U bookuser -d bookmanager   # open a SQL prompt
docker image ls                  # see the images you've built
docker system prune              # clean up stopped containers and dangling images
```

---

## 11. Next: how this feeds Jenkins and AWS

The Dockerfiles now hold the "how to build" knowledge, so the CI pipeline stays short. A future `Jenkinsfile` will roughly:

1. **Checkout** the code from Git. *The folder isn't a Git repo yet; that's the first prerequisite.*
2. **Test the backend:** `./mvnw test` against a throwaway Postgres container (or Testcontainers).
3. **Test the frontend:** `npm ci && npm test` (Vitest).
4. **Build images:** `docker build -t book-manager-api:${BUILD_NUMBER} app` and `docker build -t book-manager-ui:${BUILD_NUMBER} book-manager-ui`, tagged with the build number so every release can be traced.
5. **Push images** to a registry. On AWS that's **Amazon ECR**.
6. **Deploy:** for example ECS (Fargate), with the database on **Amazon RDS for PostgreSQL** instead of a container, and secrets from Secrets Manager.

On AWS, the same images run with different environment variables (a new `SPRING_DATASOURCE_URL` pointing at RDS, for example). This is why the configuration comes from environment variables and not hardcoded values. [GUIDE-AWS-DEPLOYMENT.md](GUIDE-AWS-DEPLOYMENT.md) walks through a first version of this by hand.

