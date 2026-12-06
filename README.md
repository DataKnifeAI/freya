# Freya (legacy monorepo)

![Freya](freya.png)

This repository is the **archived-ready** Freya monorepo. Product code, Compose pins, stack docs, and the channel/compat manifest live elsewhere.

## Where to go

| Need | Repo |
|------|------|
| Studio UI, Compose pins, stack docs, channels | **[DataKnifeAI/freya-web](https://github.com/DataKnifeAI/freya-web)** |
| API | [DataKnifeAI/freya-api](https://github.com/DataKnifeAI/freya-api) |
| Diffusion worker | [DataKnifeAI/freya-worker](https://github.com/DataKnifeAI/freya-worker) |
| MCP | [DataKnifeAI/freya-mcp](https://github.com/DataKnifeAI/freya-mcp) |
| Kubernetes operator / CRDs | [DataKnifeAI/freya-operator](https://github.com/DataKnifeAI/freya-operator) |

**Compose / single-box:** [freya-web `deploy/compose/`](https://github.com/DataKnifeAI/freya-web/tree/main/deploy/compose)  
**Stack docs:** [freya-web `docs/stack/`](https://github.com/DataKnifeAI/freya-web/tree/main/docs/stack)  
**Channel/compat manifest:** [freya-web `channels/`](https://github.com/DataKnifeAI/freya-web/tree/main/channels)

If you reuse an existing Compose `.env` with relative `FREYA_GALLERY_DIR`, `FREYA_MODELS_DIR`, or `FREYA_SECRETS_DIR` values (for example `./data/gallery`), replace them with absolute host paths and confirm the resolved mounts match the previous install before the first `compose up` from a freya-web checkout.

Historical ComfyUI / SwarmUI / Ollama material remains under [`legacy/`](legacy/).

Stubs under [`docs/`](docs/) and [`deploy/compose/`](deploy/compose/) point at the freya-web paths.

## License

Apache-2.0 — see [LICENSE](LICENSE).
