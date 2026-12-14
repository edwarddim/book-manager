# Book Manager

A full stack CRUD app for tracking books you're reading. Add a book (typed in or looked up through the Google Books API), mark it finished, or delete it.

```
Angular UI (:4200)  ──HTTP/JSON──▶  Spring Boot API (:8080)  ──JPA──▶  PostgreSQL (:5432)
                                            │
                                            └──HTTPS + API key──▶  Google Books API
```

## Tech stack

| Layer | Technology | Version | Folder |
|-------|------------|---------|--------|
| Frontend | Angular (standalone components, signals, reactive forms) | 22.2 | `book-manager-ui/` |
| Frontend tooling | Node.js / npm / Vitest | Node 22.12+ (24 recommended), npm 11 | `book-manager-ui/` |
| Backend | Spring Boot (Web MVC, Validation, Data JPA) | 4.1.2 | `app/` |
| Backend tooling | Java / Maven wrapper | Java 21, Maven 3.10.1 (via `mvnw`) | `app/` |
| Database | PostgreSQL | 17 | Docker image `postgres:17` |
| External API | Google Books API v1 | n/a | called from the backend |
| Containers | Docker, Docker Compose | Docker Desktop | `docker-compose.yml`, `*/Dockerfile` |

## Project structure

```
book-manager/
├── README.md               ← you are here
├── GUIDE-BUILD-APP.md      ← tutorial the app was built from
├── GUIDE-DOCKER.md         ← how the Docker setup works, step by step
├── GUIDE-AWS-DEPLOYMENT.md ← deploying to AWS: EC2, then S3, ECR and RDS
├── docker-compose.yml      ← runs db + backend + frontend together
├── .env                    ← your secrets (create it; never committed)
├── app/                    ← Spring Boot API
│   ├── Dockerfile
│   ├── pom.xml, mvnw
│   └── src/main/resources/application.properties
└── book-manager-ui/        ← Angular UI
    ├── Dockerfile, nginx.conf
    ├── package.json, angular.json
    └── src/
```

## Prerequisites

| To run... | You need |
|-----------|----------|
| With Docker (recommended) | Docker Desktop, running |
| Locally, without Docker for the apps | Java 21 JDK, Node.js 22.12+ with npm 11, and Docker (or a local PostgreSQL 17) for the database |
| Book search | A Google Books API key from the Google Cloud Console (optional: everything else works without it) |

## Configuration

All settings have working defaults for local development. The only value you have to supply yourself is the Google Books API key, and only if you want search.

### Environment variables (backend)

The backend reads these in `app/src/main/resources/application.properties`. Each one falls back to the default shown when it isn't set.

| Variable | Default | What it does |
|----------|---------|--------------|
| `SPRING_DATASOURCE_URL` | `jdbc:postgresql://localhost:5432/bookmanager` | JDBC URL of the database. In Docker it's set to `jdbc:postgresql://db:5432/bookmanager` (`db` is the compose service name). |
| `SPRING_DATASOURCE_USERNAME` | `bookuser` | Database user |
| `SPRING_DATASOURCE_PASSWORD` | `bookpass` | Database password. Use a real secret outside local development. |
| `GOOGLE_BOOKS_API_KEY` | empty | Key for the Google Books API. When empty, the app still starts and only `GET /api/books/search` returns a "not configured" error. |

### Where to put the API key

The key is a secret, so it lives in a `.env` file that Git ignores. Which `.env` is read depends on how you run the app:

| How you run it | File | Format |
|----------------|------|--------|
| Docker Compose | `book-manager/.env` (next to `docker-compose.yml`) | `GOOGLE_BOOKS_API_KEY=your-key` |
| `./mvnw spring-boot:run` from `app/` | `app/.env` (loaded by `spring.config.import=optional:file:.env[.properties]`) | `GOOGLE_BOOKS_API_KEY=your-key` |

Or set it as a normal environment variable in your shell. In PowerShell: `$env:GOOGLE_BOOKS_API_KEY="your-key"`.

### Other backend settings (`application.properties`)

| Property | Value | Notes |
|----------|-------|-------|
| `spring.jpa.hibernate.ddl-auto` | `update` | Hibernate creates or updates the `books` table on startup. Fine for development; use migrations (Flyway or Liquibase) before production. |
| `spring.jpa.show-sql` | `true` | Logs every SQL statement. Turn off in production. |
| `google.books.base-url` | `https://www.googleapis.com/books/v1` | Google Books endpoint |
| `google.books.max-results` | `5` | Suggestions returned per search |

### Database (Docker Compose `db` service)

| Setting | Value |
|---------|-------|
| Database | `bookmanager` |
| User / password | `bookuser` / `bookpass` |
| Port | `5432` (published to your laptop for pgAdmin or psql) |
| Data | named volume `pgdata`, kept across restarts until `docker compose down -v` |

These must match the `SPRING_DATASOURCE_*` values. If you change one, change the other.

### Frontend

The API address is set in `book-manager-ui/src/app/books/book.service.ts`:

```ts
private baseUrl = 'http://localhost:8080/api/books';
```

This works on your laptop, both with `ng serve` and with Docker. Before deploying anywhere else, switch it to the relative path `/api/books`. See [GUIDE-DOCKER.md, section 8.1](GUIDE-DOCKER.md#81-use-a-relative-api-url-in-angular) for the change and the matching `proxy.conf.json`.

The backend only accepts browser requests from `http://localhost:4200` (CORS, set in `app/src/main/java/com/fidelity/bookdemo/app/config/WebConfig.java`). If you serve the UI from another address, add it there.

### Ports

| Port | Service |
|------|---------|
| 4200 | UI (`ng serve`, or nginx in Docker) |
| 8080 | Backend API |
| 5432 | PostgreSQL |

## Running the app

### Option A: Docker Compose (everything in containers)

```bash
# from the book-manager folder
docker compose up --build
```

Then open <http://localhost:4200>. Stop with `Ctrl+C` or `docker compose down`.

> If you still have the older `book-manager-db` container from the tutorial, stop it first (`docker stop book-manager-db`). Both use port 5432.

For how each Dockerfile and the compose file work, plus troubleshooting, see **[GUIDE-DOCKER.md](GUIDE-DOCKER.md)**. To deploy to AWS, see **[GUIDE-AWS-DEPLOYMENT.md](GUIDE-AWS-DEPLOYMENT.md)**.

### Option B: Run locally (for development)

1. **Database:** start only the Postgres container.

   ```bash
   docker compose up -d db
   ```

2. **Backend:** from `app/`

   ```bash
   ./mvnw spring-boot:run        # Windows CMD: mvnw spring-boot:run
   ```

   The API is at <http://localhost:8080/api/books>.

3. **Frontend:** from `book-manager-ui/`

   ```bash
   npm install
   npm start                      # runs ng serve
   ```

   Open <http://localhost:4200>. The page reloads when you edit the code.

## API reference

Base path: `/api/books`

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/books` | List all books |
| POST | `/api/books` | Create a book. Body: `{"title": "...", "author": "...", "pages": 123}`. All three are required, title and author up to 255 characters, pages greater than 0. Returns 201, or 400 with field errors. |
| PATCH | `/api/books/{id}/finish` | Mark a book finished |
| DELETE | `/api/books/{id}` | Delete a book |
| GET | `/api/books/search?q=dune` | Look up suggestions from Google Books (needs `GOOGLE_BOOKS_API_KEY`) |

Quick test:

```bash
curl -X POST http://localhost:8080/api/books \
  -H "Content-Type: application/json" \
  -d '{"title":"Project Hail Mary","author":"Andy Weir","pages":496}'
```

## Tests

```bash
cd app && ./mvnw test            # needs the database running (step 1 above)
cd book-manager-ui && npm test   # Vitest unit tests
```

## Roadmap

- [x] Containerize with Docker and Docker Compose
- [ ] Jenkins pipeline: test, build images, push to a registry
- [ ] Deploy to AWS (images in ECR, database on RDS for PostgreSQL, secrets in Secrets Manager)
