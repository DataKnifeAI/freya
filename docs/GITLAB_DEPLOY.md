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
3. **deploy** (semver tags only) — Reads `FACELESS_CONFIG`, loads kubeconfig from `kubeconfig_var`, applies CRDs + `config/default`, sets operator image to the version tag, annotates `freya.dataknife.ai/version`.

## Legacy

`legacy/.gitlab-ci.yml` remains for ComfyUI/SwarmUI images under `legacy/`.
