# Capability: self-host

## ADDED Requirements

### Requirement: Compose stack
The repository SHALL provide a `Dockerfile` (bun base, production install, runs `src/main.ts`) and a `docker-compose.yml` with the app and `postgres:17` using named volumes, `PA_PERSISTENCE=postgres`, `PA_AUTH_MODE=session` and `PA_SETUP_CODE` and the database password taken from `.env`. No secret SHALL be committed; `.env.example` SHALL document the variables. Live model flags SHALL default to off.

#### Scenario: Config renders
- **WHEN** `docker compose config` runs with a populated `.env`
- **THEN** it SHALL succeed

### Requirement: Idempotent installer
`install.sh` (POSIX sh) SHALL require docker compose, create `.env` from the example with random secrets only when `.env` is absent, start the stack, and print the setup code once together with the URL. It SHALL NOT overwrite an existing `.env`.

#### Scenario: Second run
- **WHEN** `install.sh` runs again
- **THEN** `.env` SHALL be unchanged and the setup code SHALL NOT be printed again

### Requirement: Web dist in the image
The web client SHALL be copied into the image from `web-dist/`; `install.sh` SHALL fill that folder from a finished client build when it is empty. Without a build the API SHALL still run.

#### Scenario: No web build
- **WHEN** `web-dist/` holds no `index.html`
- **THEN** the image SHALL still build and `/healthz` SHALL answer
