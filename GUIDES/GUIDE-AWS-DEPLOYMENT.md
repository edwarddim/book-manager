# Deploying Book Manager to AWS

This guide takes the Book Manager containers from your laptop to AWS in four phases. Each phase changes one thing, so when something breaks you know what caused it.

| Phase | What runs where | What you learn |
|---|---|---|
| 0 | Everything on one EC2 instance with `docker compose` | EC2, security groups, SSH, running containers on a server |
| 1 | Angular moves to **S3** (static website) | Static hosting, CORS, why the UI and the API become different origins |
| 2 | Images are built on your laptop, pushed to **ECR**, pulled by EC2 | Container registries, IAM roles, image tags |
| 3 | PostgreSQL moves to **RDS** | Managed databases, private networking, migrating data |

You run every AWS step yourself. Each command block says whether it runs in **PowerShell on your laptop** or **bash on the EC2 instance**.

It starts from the containers built in [GUIDE-DOCKER.md](GUIDE-DOCKER.md); get `docker compose up --build` working locally first.

---

## Table of contents

1. [Where the code stands](#1-where-the-code-stands)
2. [AWS account hygiene (once, about 15 minutes)](#2-aws-account-hygiene-once-about-15-minutes)
3. [Phase 0: the whole stack on one EC2 instance](#3-phase-0-the-whole-stack-on-one-ec2-instance)
4. [Phase 1: Angular to S3](#4-phase-1-angular-to-s3)
5. [Phase 2: images in ECR](#5-phase-2-images-in-ecr)
6. [Phase 3: PostgreSQL to RDS](#6-phase-3-postgresql-to-rds)
7. [Costs (approximate, us-east-1, on-demand; check the pricing pages)](#7-costs-approximate-us-east-1-on-demand-check-the-pricing-pages)
8. [Security checklist](#8-security-checklist)

---

## 1. Where the code stands

Some of what AWS needs is already in place:

- `book.service.ts` uses the relative `/api/books` ([GUIDE-DOCKER.md](GUIDE-DOCKER.md), section 8.1), so on EC2 the browser calls nginx, which forwards to the backend. If you haven't added `proxy.conf.json` from that section yet, `ng serve` can't reach the API locally.
- The backend Dockerfile strips CRLF from `mvnw` and makes it executable, so building on Linux works even though git stores `mvnw` without the executable bit.
- The frontend is published on port 80.

The steps below add three things, each in the phase that needs it:

1. **`docker-compose.ec2.yml`** (phase 0): the compose file the server runs. It changes in each phase. Your `docker-compose.yml` stays as the local dev setup.
2. **Angular environment files** (phase 1): S3 can't forward `/api`, so the S3 build needs the API's full address while the Docker build keeps `/api`.
3. **CORS origins from a setting** (phase 1, recommended): `WebConfig` currently allows `*`, meaning any website can call your API from a visitor's browser. Listing the S3 origin is the safer setup.

## 2. AWS account hygiene (once, about 15 minutes)

- **Don't work as root.** Sign in as root once, turn on MFA, then create an admin identity for daily use (IAM Identity Center is AWS's recommendation; an IAM user with MFA is fine for a learning account).
- **Create a budget alarm.** Billing → Budgets → "Monthly cost budget", e.g. $10, emailing you at 80%. This is the best protection against a surprise bill.
- **Pick one region and stay in it**, e.g. `us-east-1`. The console only shows one region at a time, which is how forgotten instances happen.
- **Free tier:** accounts created after 15 July 2025 get up to $200 in credits on a "Free plan" for up to 6 months; older accounts have the classic 12-month free tier (750 hours/month of a micro EC2 and a micro RDS instance). Check which you have under Billing → Free Tier.

## 3. Phase 0: the whole stack on one EC2 instance

```
 browser ──HTTP:80──▶ EC2 ┌─────────────────────────────────────────┐
                          │ frontend (nginx :80) ──/api/──▶ backend │
                          │                         (:8080)          │
                          │                            │             │
                          │                         db (postgres)    │
                          └─────────────────────────────────────────┘
```

### Prepare the repo (laptop)

Create `docker-compose.ec2.yml` beside `docker-compose.yml`, then commit and push:

```yaml
# docker-compose.ec2.yml  (phase 0 version)
services:
  db:
    image: postgres:17
    environment:
      POSTGRES_DB: bookmanager
      POSTGRES_USER: bookuser
      POSTGRES_PASSWORD: ${DB_PASSWORD:?set DB_PASSWORD in .env}
    # no "ports": the database is reachable only by other containers
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U bookuser -d bookmanager"]
      interval: 5s
      timeout: 5s
      retries: 10
    restart: unless-stopped

  backend:
    build: ./app
    environment:
      SPRING_DATASOURCE_URL: jdbc:postgresql://db:5432/bookmanager
      SPRING_DATASOURCE_USERNAME: bookuser
      SPRING_DATASOURCE_PASSWORD: ${DB_PASSWORD:?set DB_PASSWORD in .env}
      GOOGLE_BOOKS_API_KEY: ${GOOGLE_BOOKS_API_KEY:-}
    depends_on:
      db:
        condition: service_healthy
    # no "ports": only nginx talks to it, over the compose network
    restart: unless-stopped

  frontend:
    build: ./book-manager-ui
    depends_on:
      - backend
    ports:
      - "80:80"            # the only port open to the world
    restart: unless-stopped

volumes:
  pgdata:
```

How it differs from `docker-compose.yml`, and why:
- **The password comes from `.env`** instead of being written in a committed file. `:?` makes compose refuse to start if it's missing, instead of silently using an empty password.
- **Only port 80 is published.** Locally you publish 5432 and 8080 for pgAdmin and `ng serve`; on a server every published port is something to defend.
- **`restart: unless-stopped`** brings the containers back after a reboot.

> If the GitHub repo is private, the EC2 needs credentials to clone it: a fine-grained personal access token with read-only access to this one repo, used once at clone time. Making the repo public is simpler, as long as no secret was ever committed (`.gitignore` already excludes `.env`).

### Security group (console: EC2 → Security Groups → Create)

A security group is a firewall attached to the instance. Name it `book-manager-web-sg`:

| Type | Port | Source | Why |
|---|---|---|---|
| SSH | 22 | **My IP** | Only your laptop can log in |
| HTTP | 80 | 0.0.0.0/0 | Anyone can load the app |

Don't open 5432 or 8080. If your home IP changes, edit the SSH rule (or skip SSH entirely with Session Manager, phase 2).

### Launch the instance (console: EC2 → Launch instance)

| Setting | Value | Why |
|---|---|---|
| Name | `book-manager` | |
| AMI | **Ubuntu Server 24.04 LTS (x86_64)** | Docker's install script supports it directly, including the compose and buildx plugins |
| Instance type | **t3.small** (2 GB) | Building the Angular and Maven images on a 1 GB t3.micro usually runs out of memory. A t3.micro works with the swap file below and some patience. |
| Key pair | Create `book-manager-key`, RSA, `.pem` | Download it once; AWS can't give it to you again |
| Network | default VPC, auto-assign public IP **on**, security group `book-manager-web-sg` | |
| Storage | **20 GB gp3** | The default 8 GB fills up with images and build cache |

Avoid `t4g` (ARM) types: in phase 2 you build images on your x86 laptop, and they wouldn't run on ARM without extra steps.

Then **allocate an Elastic IP** (EC2 → Elastic IPs → Allocate → Associate with the instance). Without it, the public IP changes every time you stop and start the instance, and in phase 1 that address gets built into the Angular app.

### Connect (laptop, PowerShell)

Windows OpenSSH refuses a key that other users can read, so lock it down first:

```powershell
icacls .\book-manager-key.pem /inheritance:r /grant:r "$($env:USERNAME):(R)"
ssh -i .\book-manager-key.pem ubuntu@<ELASTIC_IP>
```

### Install Docker (EC2, bash)

```bash
# Docker Engine + compose plugin + buildx, from Docker's official script
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu        # run docker without sudo
exit                                   # log out and back in for the group to apply

# 2 GB swap: a safety net for memory spikes during builds
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

docker version && docker compose version
```

### Clone, create `.env`, start (EC2, bash)

```bash
git clone https://github.com/edwarddim/book-manager.git
cd book-manager

cat > .env <<'ENV'
DB_PASSWORD=<a long random password, not bookpass>
GOOGLE_BOOKS_API_KEY=<your key, or leave empty>
ENV
chmod 600 .env          # only your user can read it

docker compose -f docker-compose.ec2.yml up -d --build
docker compose -f docker-compose.ec2.yml ps     # all three running, db healthy
```

The first build takes a few minutes while Maven and npm download everything.

### Verify

```bash
curl -s localhost/api/books                                 # EC2: [] or your books, via nginx
docker compose -f docker-compose.ec2.yml logs -f backend    # Ctrl+C to stop following
```

Open `http://<ELASTIC_IP>/`, add a book, reload: it should still be there.

**If it fails:** a build that dies with `Killed` or exit code 137 ran out of memory (check swap, or use t3.small). A page that loads with "Could not load books" and a 502 on `/api` means nginx can't reach the backend: check `logs backend`. A timeout from your laptop means the security group is missing the port 80 rule.

## 4. Phase 1: Angular to S3

```
 browser ──HTTP──▶ S3 website (index.html, main.js, ...)
    │
    └──HTTP:8080──▶ EC2 [ backend ──▶ db ]
```

### What changes

In phase 0 nginx served both the page and `/api`, so to the browser they were the **same origin**. Now the page comes from `http://<bucket>.s3-website-<region>.amazonaws.com` and the API from `http://<ELASTIC_IP>:8080`, a different origin. So:

1. The S3 build must call the **full API address**. A relative `/api` would go to S3, which has no API.
2. The backend must **allow that origin through CORS**, or the browser blocks the responses. Your current `*` already allows it; below is how to narrow it to just the S3 site.
3. Port 8080 must be **open** in the security group, since nothing forwards to it anymore.
4. nginx's other job, sending unknown paths to `index.html`, moves to S3's "error document" setting.

### Angular environments (laptop)

```powershell
# in book-manager-ui/
npx ng generate environments
```

That creates `src/environments/environment.ts` (production build) and `environment.development.ts` (`ng serve`) and wires them into `angular.json`. Fill them in, and add a third file for S3:

```ts
// src/environments/environment.ts             (ng build, the Docker image)
export const environment = { apiBaseUrl: '/api' };

// src/environments/environment.development.ts (ng serve; '/api' if you use proxy.conf.json)
export const environment = { apiBaseUrl: 'http://localhost:8080/api' };

// src/environments/environment.s3.ts          (the S3 build)
export const environment = { apiBaseUrl: 'http://<ELASTIC_IP>:8080/api' };
```

```ts
// src/app/books/book.service.ts
import { environment } from '../../environments/environment';
...
  private baseUrl = `${environment.apiBaseUrl}/books`;
```

In `angular.json`, under `architect.build.configurations`, add an `s3` configuration beside `production` and `development`:

```json
"s3": {
  "fileReplacements": [
    { "replace": "src/environments/environment.ts", "with": "src/environments/environment.s3.ts" }
  ]
}
```

Then build for S3 with both configurations, production settings first and the S3 address on top:

```powershell
npx ng build --configuration production,s3    # output: dist/book-manager-ui/browser
```

Your Docker image and `docker compose up` still use `/api`, so local runs don't change.

### Create the bucket (console: S3 → Create bucket)

- Name: globally unique, e.g. `book-manager-ui-<yourname>`, in the same region as the EC2.
- **Uncheck "Block all public access"** and acknowledge. A static website has to be publicly readable, and this bucket holds nothing but the built UI.
- Properties → **Static website hosting** → Enable. Index document `index.html`, error document `index.html`.
- Permissions → Bucket policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "PublicReadForWebsite",
    "Effect": "Allow",
    "Principal": "*",
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::book-manager-ui-<yourname>/*"
  }]
}
```

This allows reading files only. Nobody can list, upload or delete.

### Upload (laptop)

Install the AWS CLI v2 and sign in: `aws configure sso` if you use IAM Identity Center, otherwise `aws configure` with your IAM user's access keys (which never go in the repo).

```powershell
aws s3 sync .\dist\book-manager-ui\browser s3://book-manager-ui-<yourname> --delete
```

`--delete` removes files from the bucket that are no longer in your build, such as old hashed `main-XXXX.js` files.

### Narrow CORS (recommended, laptop)

```java
// WebConfig.java
@Configuration
public class WebConfig implements WebMvcConfigurer {

    @Value("${app.cors.allowed-origins:http://localhost:4200}")
    private String[] allowedOrigins;   // a comma-separated property becomes an array

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/**")
                .allowedOrigins(allowedOrigins)
                .allowedMethods("GET", "POST", "PATCH", "DELETE");
    }
}
```

```properties
# application.properties
app.cors.allowed-origins=${CORS_ALLOWED_ORIGINS:http://localhost:4200}
```

(`@Value` is `org.springframework.beans.factory.annotation.Value`.) Commit and push.

### Re-point the server (EC2)

`git pull`, then edit `docker-compose.ec2.yml`: **delete the `frontend` service** and give `backend` a port and the CORS variable:

```yaml
  backend:
    build: ./app
    environment:
      ...
      CORS_ALLOWED_ORIGINS: ${CORS_ALLOWED_ORIGINS}
    ports:
      - "8080:8080"
```

```bash
echo 'CORS_ALLOWED_ORIGINS=http://book-manager-ui-<yourname>.s3-website-<region>.amazonaws.com' >> .env
docker compose -f docker-compose.ec2.yml up -d --build --remove-orphans
```

`--remove-orphans` stops the old frontend container. Copy the origin exactly from the bucket's website endpoint, with `http://` and no trailing slash, because CORS compares the text exactly.

Security group: add **Custom TCP 8080 from 0.0.0.0/0**, and remove port 80 since nothing serves it now.

### Verify

Open the S3 website endpoint. In DevTools → Network, the `books` request should go to `<ELASTIC_IP>:8080` and return 200. A **CORS error** in the console means `CORS_ALLOWED_ORIGINS` doesn't match the page's origin exactly.

### Optional next level: CloudFront

The S3 website endpoint is HTTP only. Putting **CloudFront** in front gives you HTTPS and a CDN, and it can send `/api/*` to the EC2 as a second origin. Then the UI and API are the same origin again: the normal `/api` build works, CORS isn't needed, and port 8080 can be limited to CloudFront with the AWS-managed prefix list `com.amazonaws.global.cloudfront.origin-facing`. In outline: the S3 origin uses Origin Access Control with the bucket private again; the `/api/*` behavior points at the EC2's public DNS name (CloudFront origins must be domain names, not IPs), allows GET/HEAD/OPTIONS/PUT/POST/PATCH/DELETE, and uses the `CachingDisabled` cache policy with the `AllViewerExceptHostHeader` origin request policy. A good exercise after phase 3.

## 5. Phase 2: images in ECR

### ECR stores images; it doesn't run them

ECR (Elastic Container Registry) is AWS's private Docker Hub: a place to **store** images. Moving to ECR does not move your containers anywhere. They keep running on the same EC2. What changes is where that EC2 gets them:

| | Phases 0-1 | Phase 2 |
|---|---|---|
| Image is built | on the EC2, from source | on your laptop (later: by Jenkins) |
| EC2 gets it by | `docker compose build` | `docker compose pull` from ECR |
| EC2 needs | source code, Maven, npm, lots of RAM | just Docker and permission to pull |

Running containers *without* managing a server is a separate AWS service, **ECS** (with Fargate), and it pulls from ECR too. This phase is the groundwork for that.

After phase 1 only the **backend** image remains (the UI lives in S3), so you need one repository.

### Create the repository (console: ECR → Create repository)

- Name `book-manager/backend`, private, tag immutability **on**, so a tag like `v1` can never be silently overwritten.
- Lifecycle policy: "keep the last 10 images", so storage stays tiny.

### Build and push (laptop, PowerShell)

```powershell
$ACCOUNT = aws sts get-caller-identity --query Account --output text
$REGION  = "us-east-1"
$REPO    = "$ACCOUNT.dkr.ecr.$REGION.amazonaws.com/book-manager/backend"
$TAG     = git rev-parse --short HEAD          # tag = commit, so every image traces to code

aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin "$ACCOUNT.dkr.ecr.$REGION.amazonaws.com"
docker build -t "${REPO}:${TAG}" .\app
docker push "${REPO}:${TAG}"
```

The image contains no secrets: the DB password and API key arrive at runtime from `.env`. Keep it that way, because anyone who can pull an image can read every file in it.

### Give the EC2 an IAM role (console: IAM → Roles → Create)

- Trusted entity: AWS service → EC2. Name `book-manager-ec2-role`.
- Policies: **`AmazonEC2ContainerRegistryReadOnly`** (pull only; can't push or delete) and, optionally, **`AmazonSSMManagedInstanceCore`** (lets you open a shell from the console with Session Manager, so you can later close port 22 entirely).
- EC2 → the instance → Actions → Security → **Modify IAM role** → attach it.

This is least privilege: no access keys on the server. The instance gets short-lived credentials from the role automatically, and they can only pull images.

### Pull instead of build (EC2)

```bash
sudo snap install aws-cli --classic
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin <ACCOUNT>.dkr.ecr.us-east-1.amazonaws.com
```

In `docker-compose.ec2.yml`, replace `build: ./app` with:

```yaml
  backend:
    image: <ACCOUNT>.dkr.ecr.us-east-1.amazonaws.com/book-manager/backend:${BACKEND_TAG}
```

```bash
echo 'BACKEND_TAG=<the tag you pushed>' >> .env
docker compose -f docker-compose.ec2.yml pull
docker compose -f docker-compose.ec2.yml up -d
```

To deploy a new version: push a new tag from the laptop, change `BACKEND_TAG`, then `pull` and `up -d`. That loop is what the Jenkins pipeline will automate. The ECR login lasts 12 hours, so log in again before a pull if it has expired.

Nothing builds on the server anymore, so it only needs `docker-compose.ec2.yml` and `.env`.

## 6. Phase 3: PostgreSQL to RDS

```
 browser ──▶ S3 (UI)
    └──▶ EC2 [ backend ] ──5432, private──▶ RDS PostgreSQL 17
```

### Security group for the database

Create `book-manager-rds-sg` with one inbound rule: **PostgreSQL 5432, source = the security group `book-manager-web-sg`** (pick the group, not an IP). That means "anything in the web group may connect": it keeps working if the EC2's IP changes, and nothing else can reach the database.

### Create the database (console: RDS → Create database)

| Setting | Value |
|---|---|
| Creation | Standard create, engine **PostgreSQL 17** |
| Template | **Free tier** (or Dev/Test) |
| Identifier | `book-manager-db` |
| Master username / password | `bookadmin` / a new strong password |
| Instance class | **db.t4g.micro** (ARM is fine here, since AWS runs the software) |
| Storage | 20 GB gp3, storage autoscaling **off** |
| Availability | Single-AZ (Multi-AZ doubles the cost) |
| Connectivity | same VPC as the EC2, **Public access: No**, security group `book-manager-rds-sg` |
| Additional configuration | Initial database name **`bookmanager`**, backup retention 1 day |

Creation takes about 10 minutes. Copy the **endpoint** from the Connectivity tab.

### Move the data (EC2)

Skip this if your books on EC2 are test data: Hibernate's `ddl-auto=update` creates the empty table on first connect. Otherwise:

```bash
# dump from the running postgres container (custom format, -Fc)
docker compose -f docker-compose.ec2.yml exec -T db pg_dump -U bookuser -d bookmanager -Fc > bookmanager.dump

# restore into RDS, using a throwaway postgres:17 container as the client
docker run --rm -i -e PGPASSWORD='<master password>' postgres:17 \
  pg_restore -h <RDS_ENDPOINT> -U bookadmin -d bookmanager --no-owner < bookmanager.dump
```

`--no-owner` matters because RDS has no `bookuser` role yet, so the restored table belongs to `bookadmin` instead.

### Point the backend at RDS

In `.env` (these are secrets, so they belong here):

```bash
DB_URL=jdbc:postgresql://<RDS_ENDPOINT>:5432/bookmanager?sslmode=require
DB_USERNAME=bookadmin
DB_PASSWORD=<master password>
```

In `docker-compose.ec2.yml`, **delete the `db` service, the `depends_on` block, and the `pgdata` volume**, so the file becomes:

```yaml
services:
  backend:
    image: <ACCOUNT>.dkr.ecr.us-east-1.amazonaws.com/book-manager/backend:${BACKEND_TAG}
    environment:
      SPRING_DATASOURCE_URL: ${DB_URL}
      SPRING_DATASOURCE_USERNAME: ${DB_USERNAME}
      SPRING_DATASOURCE_PASSWORD: ${DB_PASSWORD}
      GOOGLE_BOOKS_API_KEY: ${GOOGLE_BOOKS_API_KEY:-}
      CORS_ALLOWED_ORIGINS: ${CORS_ALLOWED_ORIGINS}
    ports:
      - "8080:8080"
    restart: unless-stopped
```

```bash
docker compose -f docker-compose.ec2.yml up -d --remove-orphans
docker compose -f docker-compose.ec2.yml logs -f backend   # look for HikariPool "Start completed"
```

`sslmode=require` encrypts the connection to RDS (RDS for PostgreSQL 15+ requires SSL by default anyway). The old `pgdata` volume is still on disk; once the app works, remove it with `docker volume rm book-manager_pgdata`.

**Least privilege, as a follow-up:** the app now connects as the master user. Better is a dedicated `bookuser` login with rights on this one database only, created with `psql` as `bookadmin`. After that, move the password from `.env` to SSM Parameter Store or Secrets Manager.

## 7. Costs (approximate, us-east-1, on-demand; check the pricing pages)

| Resource | ~ per month if left running | Notes |
|---|---|---|
| EC2 t3.small | ~$15 | t3.micro ~$7.50; classic free tier covers 750 h of a micro |
| Public IPv4 / Elastic IP | ~$3.65 | $0.005/h for every public IPv4; classic free tier includes 750 h |
| EBS 20 GB gp3 | ~$1.60 | |
| RDS db.t4g.micro + 20 GB | ~$14 | classic free tier covers 750 h of a micro + 20 GB |
| S3, ECR | cents | a few MB of files, a few hundred MB of images |
| CloudFront (optional) | $0 at this scale | 1 TB/month always free |

On the newer credit-based free plan, all of this draws down your credits. **Stopping** the EC2 and RDS instances pauses compute charges, but storage and the Elastic IP still bill, and AWS restarts a stopped RDS instance automatically after 7 days.

**Teardown, in this order:** delete the RDS instance (a final snapshot only if you want the data; snapshots bill too) → terminate the EC2 → **release the Elastic IP** → delete the ECR repository → empty and delete the S3 bucket → delete the security groups and IAM role. Check Billing → Bills the next day for anything left over.

## 8. Security checklist

- [ ] Root has MFA and isn't used day to day; a budget alarm exists
- [ ] SSH (22) is open only to your IP, or closed in favour of Session Manager
- [ ] Postgres is never reachable from the internet (no published 5432; RDS public access No)
- [ ] Secrets live only in `.env` on the server (`chmod 600`), never in git or in an image
- [ ] The EC2 uses an IAM role with ECR **read-only**, with no access keys on the server
- [ ] The S3 bucket policy allows `s3:GetObject` only
- [ ] CORS lists exact origins instead of `*`
- [ ] The database password on AWS is new, not `bookpass`

*Sources: [AWS Free Tier update](https://aws.amazon.com/blogs/aws/aws-free-tier-update-new-customers-can-get-started-and-explore-aws-with-up-to-200-in-credits), [AWS Free Tier FAQs](https://aws.amazon.com/free/faqs/), [RDS free tier](https://aws.amazon.com/rds/free), [Public IPv4 charge](https://aws.amazon.com/blogs/aws/new-aws-public-ipv4-address-charge-public-ip-insights), [VPC pricing](https://aws.amazon.com/vpc/pricing/).*
