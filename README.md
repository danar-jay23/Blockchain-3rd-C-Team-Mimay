# Jolli BHauz

Jolli BHauz is a Blockchain-based payments ledger and boarding-house management system with a React/Vite frontend, a Java Spring Boot API, and MySQL. It manages rooms, tenants, leases, billings, payments, security deposits, activity logs, and a hash-linked payment ledger. The public site supports room applications and tenant accounts.

## Repository contents

| Path | Contents |
| --- | --- |
| `backend/` | Spring Boot source, Maven dependencies, configuration, and NetBeans run actions |
| `frontend/` | React source, assets, Vite configuration, and npm lockfile |
| `database/jolli bhauz db.sql` | Current MySQL schema for a new installation, plus the three required roles |

The repository includes this one SQL file; historical migrations are excluded. The dump contains no tenant, billing, payment, or account records.

## Requirements

- Java 17 or newer, Maven 3.6.3 or newer
- MySQL 8 (schema exported by MySQL 8.0.44)
- Node.js and npm compatible with `frontend/package-lock.json`

## Local setup

1. Clone the repository. Create a MySQL account with access to `jollibhauz_db`.
2. Import `database/jolli bhauz db.sql` **into a new or disposable database only**. The dump has `DROP TABLE IF EXISTS` statements; running it against an occupied database destroys its existing data. Open the file in MySQL Workbench, or run from the repository root:

   ```powershell
   Get-Content -Raw -LiteralPath 'database/jolli bhauz db.sql' | mysql -u root -p
   ```

   Import creates the database, all tables and relationships, and the `admin`, `tenant`, and `staff` roles. It does not create an account.

3. Set the backend environment variables in your terminal or IDE. `backend/.env.example` documents the settings; Spring Boot does not load this file automatically.

   ```powershell
   $env:DB_URL = 'jdbc:mysql://localhost:3306/jollibhauz_db?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Manila'
   $env:DB_USERNAME = 'jollibhauz_app'
   $env:DB_PASSWORD = '<local-mysql-password>'
   $env:FRONTEND_URL = 'http://localhost:5173'
   $env:JWT_SECRET = '<random-secret-at-least-32-bytes>'
   $env:BOOTSTRAP_ADMIN_USERNAME = '<admin-username>'
   $env:BOOTSTRAP_ADMIN_EMAIL = '<admin-email>'
   $env:BOOTSTRAP_ADMIN_PASSWORD = '<admin-password>'
   ```

   The first backend start creates the admin account. Remove the three `BOOTSTRAP_ADMIN_*` variables afterward.

4. Start the backend with `cd backend; mvn spring-boot:run` (or run `com.jollibhauz.api.JolliBhauzApplication` in NetBeans). Verify `http://localhost:8080/api/health` reports `status: ok` and `database: connected`.
5. In a second terminal, run `cd frontend; npm ci; npm run dev`. Open `http://localhost:5173`. Vite proxies `/api` to port 8080.

### Optional integrations

- Tenant Google sign-in needs the same OAuth Web Client ID in backend `GOOGLE_CLIENT_ID` and frontend `VITE_GOOGLE_CLIENT_ID`. Copy `frontend/.env.example` to the Git-ignored `frontend/.env.local`, set the client ID, and restart Vite. Never put client secrets in frontend variables.
- Email replies and password-change codes use `SPRING_MAIL_HOST`, `SPRING_MAIL_PORT`, `SPRING_MAIL_USERNAME`, `SPRING_MAIL_PASSWORD`, and optionally `MAIL_FROM`. See `backend/.env.example`.
- Uploads use `UPLOAD_DIR` (defaults to `uploads` locally). Back up uploads and the database together.

## Build and deployment

```powershell
cd backend
mvn clean package
cd ../frontend
npm ci
npm run build
```

The backend JAR is in `backend/target/`; static frontend assets are in `frontend/dist/`. Generated files are excluded from Git.

For a new server, provision MySQL 8, import the schema once, and create a dedicated application account. Serve `frontend/dist/` over HTTPS and proxy `/api/` to the Spring Boot process bound to `127.0.0.1:8080`. Leave `VITE_API_URL` unset when the site and API share an origin. Configure the process privately with `SPRING_PROFILES_ACTIVE=production`, `DB_URL`, `DB_USERNAME`, `DB_PASSWORD`, `FRONTEND_URL` (HTTPS origin without a trailing slash), `JWT_SECRET`, and `UPLOAD_DIR` (absolute persistent path). A remote database requires verified TLS (`sslMode=VERIFY_IDENTITY`). Keep backend and MySQL ports off the public network.

The production profile enables a workspace identity gateway by default. Set a private random 64-hex-character `WORKSPACE_GATEWAY_SECRET`; configure your identity-aware gateway to verify admin/staff identity and send `X-Jolli-Verified-Email` and `X-Jolli-Gateway` to the API. Reject client-provided versions of those headers. Configure `TRUSTED_PROXY_PATTERN` for the immediate trusted proxy and have it replace incoming forwarded IP headers.

**Existing deployments:** Never import the schema dump over an existing database. Back up the database and uploads, then apply schema changes for that installation separately. This repository contains a current-schema snapshot, not incremental production migrations.

Backend configuration is in `backend/src/main/resources/application.properties` and `application-production.properties`; frontend build settings are in `frontend/vite.config.js`. Maven dependencies are declared in `backend/pom.xml`; `frontend/package-lock.json` records the npm tree. Secrets, database backups, generated assets, and uploaded files belong outside Git.
