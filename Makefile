.PHONY: help

help: ## Show this help
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z_-]+:.*?## / {printf "  %-18s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
	@echo ""
	@echo "This monorepo no longer builds Freya product code."
	@echo "Compose / stack docs / channels: https://github.com/DataKnifeAI/freya-web"
	@echo "Peels: freya-web freya-api freya-worker freya-mcp freya-operator"
	@echo "Legacy Comfy/Swarm stack: legacy/"
