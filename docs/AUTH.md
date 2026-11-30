# Freya authentication

Studio (API / UI / MCP) and auth Secrets live **in cluster** for the k8s path. The diffusion worker is usually **out of cluster** on the GPU host and authenticates with `FREYA_WORKER_TOKEN` / `FreyaDiffusionWorker.spec.authSecretRef` over its URL — see [ARCHITECTURE.md](ARCHITECTURE.md).

**Compose (single-system):** no operator or admin Secret CRD. Set `FREYA_ADMIN_USER` / `FREYA_ADMIN_PASSWORD` (and optional `FREYA_API_TOKEN` / `FREYA_WORKER_TOKEN`) in `deploy/compose/.env`. See [COMPOSE.md](COMPOSE.md).

## Default / fallback (game-operator style)

Game operators (Palworld / Dragonwilds / Satisfactory Server Manager) provision an
**admin login** Secret (`admin` + `admin-password`) and protect the UI with HTTP Basic.

Freya mirrors that as the human default:

| Piece | Behavior |
|-------|----------|
| `FreyaStudio.spec.generateAdminSecrets` | Default **true**. Operator ensures `{name}-admin` Secret (`username`, `admin-password`) and, if `apiTokenSecretRef` is unset, `{name}-api-token` (`token`). |
| Status | `adminCredentialsSecretName`, `adminCredentialsGenerated`, `apiTokenSecretName` (never the password). |
| API | `FREYA_ADMIN_USER` / `FREYA_ADMIN_PASSWORD` from the admin Secret. Public `GET /v1/auth/status`, `POST /v1/auth/login`. Protected `/v1/*` accepts **Bearer** (machine token) or **Basic** (admin). |
| UI | Login modal + locked banner when unauthenticated; Send / Suggest / Run disabled with reason. |
| Machine clients | MCP / workers keep using the API bearer Secret — not the admin password. |

Read the admin password (operators only):

```bash
kubectl -n freya get secret freya-admin -o jsonpath='{.data.admin-password}' | base64 -d; echo
```

BYO: set `generateAdminSecrets: false` and `adminCredentialsSecretRef.name`, plus `apiTokenSecretRef`.

## Longer-term: Authentik + Stoat

- **Authentik** (`https://auth.dataknife.net`) is the lab IdP (gitops-tools). Most DockFire “Sign in” apps use it.
- **Stoat** (`stoat.dataknife.net`) is self-hosted chat (stoat-operator). Its **admin panel** already uses Authentik OIDC (`authentikId` / `authentikSecret` / `authentikIssuer` Secret) — not Traefik forward-auth on the chat UI itself.
- **Next Freya SSO step** (not implemented here): Authentik OAuth2/OIDC app for `freya.dataknife.net`, CRD fields `spec.oidc.secretRef` + issuer/client, API routes `/v1/auth/oidc/start|callback`, UI “Sign in with Authentik”. Keep admin password + machine bearer as fallback (same split as Stoat admin SSO vs game-operator basic).

**Login page first (lab today):** Freya’s UI is public. The sign-in dialog offers **Sign in with Authentik** (outpost start → `GET /v1/auth/sso`) or **Admin** username/password (`POST /v1/auth/login`). ForwardAuth is attached only to `/v1/auth/sso` so Authentik is opt-in, not a gate in front of the chooser. Logout revokes the session, returns to the login page, and (for SSO) hits `/outpost.goauthentik.io/sign_out`.

**When auth is enabled** (`FREYA_API_TOKEN` / admin password):

| Piece | Behavior |
|-------|----------|
| Session | Per-user bearer (`s_…`); machine API token stays for MCP/workers |
| Workspace | Chat sessions, favorites, studio prefs → `FREYA_USERS_DIR/workspaces/<user>.json` |
| Gallery | New artifacts tagged `owner`; users see own (+ legacy unowned); admins see all |
| Roles | `lee` + `admin` bootstrap as **admin**; others default **user**. Admin tab manages roles |
| Admin-only UI | Models, Worker, Settings, Admin — hidden from normal users |
| API keys | OpenRouter / Civitai / HF stay in `FREYA_SECRETS_FILE` (server); not kept in the browser after save |

Native Freya OIDC (`spec.oidc` + `/v1/auth/oidc/*`) can still replace the ForwardAuth exchange later — follow Stoat-admin’s Authentik OIDC provider pattern when that lands.
