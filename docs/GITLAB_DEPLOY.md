# GitLab deploy & versioning

GitHub `main` mirrors to [dk-raas/dkai/tools/freya](https://gitlab.com/dk-raas/dkai/tools/freya). Harbor publish, semver release, and faceless deploy run in GitLab CI (`.gitlab-ci.yml`).

## Group variables (`dk-raas/dkai`)

| Name | Purpose | Flags |
|------|---------|-------|
| `HARBOR_*` | Registry push (existing) | Protected / Masked as appropriate |
| `PRD_APPS_KUBECONFIG` | Base64 kubeconfig for `prd-apps` (sibling convention) | Protected, Masked |
| `FACELESS_CONFIG` | Non-secret YAML routing for deploy (see `deploy/faceless-config.example.yaml`) | Protected, not Masked |

Create/update under [Group CI/CD variables](https://gitlab.com/groups/dk-raas/dkai/-/settings/ci_cd).

## Pipeline

1. **docker** — Build/push `freya-operator`, `freya-api`, `freya-web`, `freya-diffusion-worker`, `freya-mcp` to Harbor (`:latest`, `:$CI_COMMIT_SHORT_SHA`, and `:$CI_COMMIT_TAG` when tagged).
2. **release** (main only) — Creates semver tag `v0.1.$CI_PIPELINE_IID` (schematic-style; not `scroll-*`).
3. **deploy** (semver tags only) — Reads `FACELESS_CONFIG`, loads kubeconfig from `kubeconfig_var`, applies CRDs + `config/default`, then updates **all** release-tagged components to `$CI_COMMIT_TAG`:
   - **Operator** — `set image` + rollout in `namespace` (default `freya-system`)
   - **FreyaStudio** — patch `apiImage` / `uiImage` / `mcpImage`; wait for `{studio}-api` / `{studio}-ui` / `{studio}-mcp`
   - **FreyaDiffusionWorker** — patch `spec.image`; wait for in-cluster Deployment if `placement: incluster`; for `external`, CR desired tag is updated and the GPU host still runs `./scripts/update-local-worker.sh --from-cr <name>`

### Component targeting (`FACELESS_CONFIG`)

| Key | Default | Purpose |
|-----|---------|---------|
| `namespace` | `freya-system` | Operator Deployment |
| `studio_namespace` | `freya` | FreyaStudio + FreyaDiffusionWorker namespace (samples) |
| `studio_name` | `freya` | FreyaStudio CR name |
| `worker_name` | `freya-gpu` | FreyaDiffusionWorker CR name |

Missing CRs are skipped with a log line (operator deploy still proceeds).

Studio / worker waits poll until Deployment container images include `$CI_COMMIT_TAG` (operator reconcile), then `rollout status` — so the job does not succeed on the previous generation.

## Lint `.gitlab-ci.yml` on GitHub (shareable)

GitHub Actions catches YAML footguns (especially **duplicate job keys**, which GitLab silently keeps the last of) without needing a GitLab token. The **reusable** workflow lives in [DataKnifeAI/github-workflows](https://github.com/DataKnifeAI/github-workflows):

| File | Role |
|------|------|
| `DataKnifeAI/github-workflows` → `reusable-lint-gitlab-ci.yml` + `.yamllint-gitlab-ci.yml` | Shared yamllint (`key-duplicates`) |
| Freya `.github/workflows/lint-gitlab-ci.yml` | Thin caller (root + `legacy/.gitlab-ci.yml`) |
| Freya `.yamllint-gitlab-ci.yml` | Optional local override (else shared config) |

Other repos:

```yaml
jobs:
  lint-gitlab-ci:
    uses: DataKnifeAI/github-workflows/.github/workflows/reusable-lint-gitlab-ci.yml@main
    with:
      path: .gitlab-ci.yml
```

Optional later: `glab ci lint` / GitLab CI Lint API when a project token is available (schema-aware; not required for duplicate-key detection).

## Channel / update-checker (TODO, not implemented)

See Project note (and this heading as the in-repo pointer): research an active checker that notifies users to update using channel tags `stable` / `latest` / `experimental`, including a possible future **split of component repos** (UI / API / MCP / …). Current CI pins explicit semver on CRs; channel promotion and multi-repo channels are later work.

## Legacy

`legacy/.gitlab-ci.yml` remains for ComfyUI/SwarmUI images under `legacy/`.
