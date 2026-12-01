import { useEffect, useRef, useState } from "react";
import { api, AUTH_REQUIRED_EVENT, hasBrowserBearer, isMockMode, postChat } from "./api.js";
import {
  BEGINNER_EXAMPLE,
  demoCivitaiQuery,
  generateOfferForTurn,
  partitionAssistantReply,
  routeLineForMessage,
} from "./mockApi.js";

const AUTOMATION_MODES = ["plan", "auto", "yolo"];
const AUTOMATION_LABELS = { plan: "Plan", auto: "Auto", yolo: "YOLO" };
const AUTOMATION_STORAGE_KEY = "freya.automationMode";
const MODELS_STORAGE_KEY = "freya.models";
/** Composer generation path: `cloud` (OpenRouter) | `local` (worker). */
const GENERATE_BACKEND_STORAGE_KEY = "freya.generateBackend";
const SESSIONS_STORAGE_KEY = "freya.sessions";
const SIDEBAR_STORAGE_KEY = "freya.sidebarOpen";
const WORKSPACE_SPLIT_STORAGE_KEY = "freya.workspaceSplit";
/** Default / clamp for left chat pane width as % of `.workspace`. */
const WORKSPACE_SPLIT_DEFAULT = 45;
const WORKSPACE_SPLIT_MIN_LEFT_PX = 340;
const WORKSPACE_SPLIT_MIN_RIGHT_PX = 280;
const THEME_STORAGE_KEY = "freya.theme";
const TAB_STORAGE_KEY = "freya.tab";
/** Top-level Studio tabs (nav + restore must stay in sync). */
const STUDIO_TABS = [
  "gallery",
  "agent",
  "metrics",
  "help",
  "guidelines",
  "models",
  "worker",
  "settings",
  "admin",
];
/** Tabs only for admins when user auth is enabled. */
const ADMIN_ONLY_TABS = new Set(["models", "worker", "settings", "admin"]);

/** Empty Auto fallbacks → API uses Privacy/Alignment built-in matrix. */
const EMPTY_AUTO_FALLBACKS = {
  agent: "",
  agentZdr: "",
  image: "",
  imageZdr: "",
  video: "",
  videoZdr: "",
  router: "",
  costTier: "medium",
};

function normalizeAutoFallbacks(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const pick = (k) => {
    const v = typeof r[k] === "string" ? r[k].trim() : "";
    return v.toLowerCase() === "auto" ? "" : v;
  };
  const cost = String(r.costTier || "medium").trim().toLowerCase();
  return {
    agent: pick("agent"),
    agentZdr: pick("agentZdr"),
    image: pick("image"),
    imageZdr: pick("imageZdr"),
    video: pick("video"),
    videoZdr: pick("videoZdr"),
    router: pick("router"),
    costTier: ["low", "high", "max"].includes(cost) ? cost : "medium",
  };
}

const COST_TIERS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "max", label: "Max" },
];

function costTierCurrent(value) {
  return COST_TIERS.find((t) => t.id === value) || COST_TIERS[1];
}

/** First-login / first-use acknowledgment of user liability guidelines. */
const GUIDELINES_ACK_STORAGE_KEY = "freya.guidelinesAck";
/** Persistent Civitai library (survives sessions). Distinct from session Pin. */
const FAVORITES_STORAGE_KEY = "freya.civitaiFavorites";
/** Community image favorites. Not Civitai model cards. */
const IMAGE_FAVORITES_STORAGE_KEY = "freya.communityImageFavorites";
/** Session-scoped map of Civitai model/version ids known missing (404). */
const CIVITAI_GONE_STORAGE_KEY = "freya.civitaiGone";
const COMMUNITY_PAGE_SIZE = 20;
const CIVITAI_MISSING_CODE = "civitai_model_not_found";
const CIVITAI_MISSING_NOTE =
  "Cannot resolve — missing on Civitai";

/** Third-party policy links (README + Settings + Guidelines tab stay in sync). */
const POLICY_LINKS = {
  openrouter: [
    { label: "Terms", href: "https://openrouter.ai/terms" },
    { label: "Privacy", href: "https://openrouter.ai/privacy" },
    {
      label: "Data collection",
      href: "https://openrouter.ai/docs/guides/privacy/data-collection",
    },
    { label: "ZDR", href: "https://openrouter.ai/docs/guides/features/zdr" },
  ],
  civitai: [
    { label: "Terms", href: "https://civitai.com/content/tos" },
    { label: "Privacy", href: "https://civitai.com/content/privacy" },
    { label: "Content moderation", href: "https://civitai.com/content/moderation" },
    { label: "Real-people rules", href: "https://civitai.com/content/rules/real-people" },
  ],
  huggingface: [
    { label: "Terms", href: "https://huggingface.co/terms-of-service" },
    { label: "Privacy", href: "https://huggingface.co/privacy" },
    { label: "Content policy", href: "https://huggingface.co/content-policy" },
  ],
};

function readGuidelinesAck() {
  try {
    return localStorage.getItem(GUIDELINES_ACK_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function persistGuidelinesAck() {
  try {
    localStorage.setItem(GUIDELINES_ACK_STORAGE_KEY, "1");
  } catch {
    /* private mode / quota */
  }
}

function PolicyLinkRow({ links }) {
  return links.map((l, i) => (
    <span key={l.href}>
      {i > 0 ? " · " : null}
      <a href={l.href} target="_blank" rel="noreferrer">
        {l.label}
      </a>
    </span>
  ));
}

/** Compact “?” control — opens Help tab at a section id (`help-zdr`, …). */
function HelpQ({ topic, onOpen, label }) {
  const title = label ? `Help: ${label}` : "Help";
  return (
    <button
      type="button"
      className="help-q"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpen?.(topic);
      }}
    >
      ?
    </button>
  );
}

function HelpSection({ id, title, children, active }) {
  return (
    <article id={id} className={`help-section${active ? " is-active" : ""}`}>
      <h3 className="help-section-title">{title}</h3>
      <div className="help-section-body">{children}</div>
    </article>
  );
}

function GuidelinesBody({ compact = false }) {
  return (
    <div className={compact ? "guidelines-body is-compact" : "guidelines-body"}>
      <p>
        <strong>Freya is a tool.</strong> It helps you plan prompts and call image/chat APIs you
        configure. It does not decide what is legal where you live, and it does not police your
        prompts or outputs beyond what third-party providers already enforce.
      </p>
      <p>
        <strong>You are responsible.</strong> Generated or downloaded content may be illegal or
        restricted under your country or state law. You alone are liable for how you use Freya,
        what you generate, and what you publish or share — not Freya, DataKnifeAI, or the
        operators of this instance.
      </p>
      <p>
        <strong>Bring your own keys and hardware.</strong> You supply OpenRouter / Civitai / HF
        credentials and any local GPU worker. Those accounts and machines are yours; Freya only
        relays requests you initiate.
      </p>
      <p>
        <strong>Follow third-party policies.</strong> Using Freya means you agree to comply with
        each provider’s terms, privacy, and content rules for any keys you configure and any
        prompts or assets you send or download:
      </p>
      <ul className="guidelines-policy-list">
        <li>
          <strong>OpenRouter</strong> — <PolicyLinkRow links={POLICY_LINKS.openrouter} />
        </li>
        <li>
          <strong>Civitai</strong> — <PolicyLinkRow links={POLICY_LINKS.civitai} />
        </li>
        <li>
          <strong>Hugging Face</strong> — <PolicyLinkRow links={POLICY_LINKS.huggingface} />
        </li>
      </ul>
      {!compact && (
        <p className="hint">
          Acknowledgment is stored in this browser as{" "}
          <code>{GUIDELINES_ACK_STORAGE_KEY}</code>. Clear site data to see the prompt again.
        </p>
      )}
    </div>
  );
}
const CIVITAI_SUBVIEW_STORAGE_KEY = "freya.civitaiSubview";
/** Left cluster then Downloads (rightmost in subnav). */
const CIVITAI_SUBVIEWS = ["search", "favorites", "installed", "downloads"];
/** Debounce for Civitai search-as-you-type (ms). */
const CIVITAI_SEARCH_DEBOUNCE_MS = 350;
/** Must match Civitai `types=` enum (no LyCORIS — those models are typed LoCon). */
const CIVITAI_SEARCH_TYPES = "LORA,LoCon,DoRA,Checkpoint,TextualInversion,VAE";
/** Page size for Agent → Search infinite scroll (cap is freya.civitaiSearchLimit). */
const CIVITAI_SEARCH_PAGE_SIZE = 20;
const CIVITAI_SEARCH_LIMIT_KEY = "freya.civitaiSearchLimit";
const CIVITAI_SEARCH_LIMIT_DEFAULT = 100;
const CIVITAI_SEARCH_LIMIT_MIN = 1;
const CIVITAI_SEARCH_LIMIT_MAX = 100;

function readCivitaiSearchLimit() {
  try {
    const n = Number(localStorage.getItem(CIVITAI_SEARCH_LIMIT_KEY));
    if (Number.isFinite(n)) {
      return Math.min(
        CIVITAI_SEARCH_LIMIT_MAX,
        Math.max(CIVITAI_SEARCH_LIMIT_MIN, Math.round(n)),
      );
    }
  } catch {
    /* ignore */
  }
  return CIVITAI_SEARCH_LIMIT_DEFAULT;
}

function persistCivitaiSearchLimit(n) {
  const clamped = Math.min(
    CIVITAI_SEARCH_LIMIT_MAX,
    Math.max(CIVITAI_SEARCH_LIMIT_MIN, Math.round(Number(n) || CIVITAI_SEARCH_LIMIT_DEFAULT)),
  );
  try {
    localStorage.setItem(CIVITAI_SEARCH_LIMIT_KEY, String(clamped));
  } catch {
    /* ignore */
  }
  return clamped;
}
/** Local freya-worker / freya-local-worker defaults (see .env.example, docs/LOCAL.md). */
const DEFAULT_WORKER_HOST = "localhost";
const DEFAULT_WORKER_PORT = "8091";

/** Status suffix for active base — reflects Diffusers engine, not stub-era copy. */
function activeBaseEngineHint(modelLoaded, workerStats) {
  if (!modelLoaded?.model) return "";
  const engineName =
    modelLoaded.engine ||
    workerStats?.engine?.engine ||
    workerStats?.worker?.engine?.engine ||
    "";
  const enginePayload = workerStats?.engine || workerStats?.worker?.engine || null;
  const engineOk = enginePayload?.ok === true;
  if (modelLoaded.loadedInVram === true) {
    return engineName ? ` — loaded in VRAM (${engineName})` : " — loaded in VRAM";
  }
  if (engineName === "diffusers-unreachable") {
    return " — selected; Diffusers engine unavailable";
  }
  if (engineName === "diffusers" || (engineOk && engineName)) {
    return " — selected; Diffusers loads on demand";
  }
  if (!engineName || engineName === "stub") {
    return " — selected on disk; no Diffusers engine configured";
  }
  return ` — selected (${engineName})`;
}

/** Label container vs host models path when both are known. */
function modelsDirHint(workerStats) {
  const dir = workerStats?.modelsDir;
  if (!dir) return null;
  const host = workerStats?.modelsDirHost || workerStats?.worker?.modelsDirHost || null;
  const containerish =
    dir === "/models" || dir === "/data/models" || dir.startsWith("/models/");
  if (host) {
    return `Models dir: ${host} (container: ${dir})`;
  }
  if (containerish) {
    return `Models dir (container path): ${dir}`;
  }
  return `Models dir: ${dir}`;
}

function parseWorkerEndpoint(url) {
  // No saved URL → show local defaults in the fields (hasWorker still uses persisted settings).
  const empty = {
    host: DEFAULT_WORKER_HOST,
    port: DEFAULT_WORKER_PORT,
    advancedUrl: "",
    useAdvanced: false,
  };
  if (!url || !String(url).trim()) return empty;
  try {
    const u = new URL(String(url).trim());
    const path = (u.pathname || "/").replace(/\/$/, "") || "";
    const simpleHttp =
      u.protocol === "http:" && !path && !u.search && !u.hash && Boolean(u.hostname);
    if (simpleHttp) {
      return {
        host: u.hostname,
        port: u.port || DEFAULT_WORKER_PORT,
        advancedUrl: "",
        useAdvanced: false,
      };
    }
    return {
      host: "",
      port: "",
      advancedUrl: String(url).trim(),
      useAdvanced: true,
    };
  } catch {
    return {
      host: "",
      port: "",
      advancedUrl: String(url).trim(),
      useAdvanced: true,
    };
  }
}

function composeWorkerUrl(host, port) {
  const h = String(host || "").trim();
  if (!h) return "";
  const p = String(port || DEFAULT_WORKER_PORT).trim() || DEFAULT_WORKER_PORT;
  return `http://${h}:${p}`;
}

/** Studio origin for setup script URLs (same host that serves /scripts/…). */
function studioOrigin() {
  try {
    if (typeof window !== "undefined" && window.location?.origin) {
      return window.location.origin;
    }
  } catch {
    /* ignore */
  }
  return "";
}

function shellSingleQuote(s) {
  return `'${String(s ?? "").replace(/'/g, `'\\''`)}'`;
}

/** Linux one-liner with machine token substituted (Worker tab Setup). */
function buildLinuxWorkerSetupCmd({ origin, token, apiUrl }) {
  const base = (origin || "").replace(/\/$/, "") || "<studio-origin>";
  const tok = token?.trim() || "<machine-token>";
  const api = (apiUrl || base).replace(/\/$/, "");
  return `curl -fsSL ${base}/scripts/setup-local-worker.sh | bash -s -- --token ${shellSingleQuote(tok)} --api-url ${shellSingleQuote(api)}`;
}

/** Windows PowerShell one-liner with machine token substituted. */
function buildWindowsWorkerSetupCmd({ origin, token, apiUrl }) {
  const base = (origin || "").replace(/\/$/, "") || "<studio-origin>";
  const tok = (token?.trim() || "<machine-token>").replace(/'/g, "''");
  const api = ((apiUrl || base).replace(/\/$/, "") || base).replace(/'/g, "''");
  // PowerShell subexpression $(irm …) — escape $ so JS template literals leave it alone.
  return `iex "& { \$(irm '${base}/scripts/setup-local-worker.ps1') } -Token '${tok}' -ApiUrl '${api}'"`;
}

/** Run on the GPU host after patching FreyaDiffusionWorker.spec.image (external workers). */
function buildLinuxWorkerUpdateCmd({ origin }) {
  const base = (origin || "").replace(/\/$/, "") || "<studio-origin>";
  return `curl -fsSL ${base}/scripts/update-local-worker.sh | bash -s -- --from-cr freya-gpu`;
}

function readFavorites() {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed.filter((x) => x && (x.id != null || x.name) && x.kind !== "community-image")
      : [];
    return dedupeFavoriteAssets(list);
  } catch {
    return [];
  }
}

function writeFavorites(list) {
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(list.slice(0, 200)));
  } catch {
    /* ignore quota */
  }
}

function readImageFavorites() {
  try {
    const raw = localStorage.getItem(IMAGE_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return dedupeCommunityItems(
      Array.isArray(parsed) ? parsed.map(normalizeImageFavorite).filter(Boolean) : [],
    );
  } catch {
    return [];
  }
}

function writeImageFavorites(list) {
  try {
    localStorage.setItem(IMAGE_FAVORITES_STORAGE_KEY, JSON.stringify(list.slice(0, 200)));
  } catch {
    /* ignore quota */
  }
}

/** Civitai thumbnail vs original paths for the same file become one key. */
function canonicalCommunityMediaUrl(raw) {
  const s = String(raw || "").trim();
  if (!s.startsWith("https://")) return "";
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    const path = u.pathname
      .replace(/\/width=\d+\//gi, "/original=true/")
      .replace(/\/original=true\//gi, "/original=true/");
    const file = path.split("/").filter(Boolean).pop() || "";
    if (!file) return "";
    return `${host}/${file}`.toLowerCase();
  } catch {
    return s
      .toLowerCase()
      .split("#")[0]
      .split("?")[0]
      .replace(/\/width=\d+\//gi, "/original=true/");
  }
}

function communityMediaKeys(item) {
  const keys = [];
  if (item?.id != null && String(item.id).trim() !== "") {
    keys.push(`id:${item.id}`);
  }
  const urlKey = canonicalCommunityMediaUrl(item?.url || item?.thumbnailUrl);
  if (urlKey) keys.push(`url:${urlKey}`);
  return keys;
}

function communityItemsMatch(a, b) {
  if (!a || !b) return false;
  const setB = new Set(communityMediaKeys(b));
  return communityMediaKeys(a).some((k) => setB.has(k));
}

function dedupeCommunityItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    const keys = communityMediaKeys(item);
    if (!keys.length) continue;
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    out.push(item);
  }
  return out;
}

function civitaiStudioMediaSrc(raw) {
  const s = String(raw || "").trim();
  if (!s || isMockMode()) return s;
  if (!/^https:\/\/(image\.civitai\.(com|red)|blobs-b2\.civitai\.com)/i.test(s)) {
    return s;
  }
  return `/v1/civitai/media?url=${encodeURIComponent(s)}`;
}

/** Load image favorites and migrate legacy community-image rows out of model favorites. */
function bootstrapImageFavorites() {
  let images = dedupeCommunityItems(readImageFavorites());
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) {
      if (images.length) writeImageFavorites(images);
      return images;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      if (images.length) writeImageFavorites(images);
      return images;
    }
    const legacy = parsed
      .filter((f) => f && f.kind === "community-image")
      .map(normalizeImageFavorite)
      .filter(Boolean);
    const modelOnly = parsed.filter((f) => !f || f.kind !== "community-image");
    if (legacy.length) {
      images = dedupeCommunityItems([...legacy, ...images]);
      writeImageFavorites(images);
    }
    if (legacy.length || modelOnly.length !== parsed.length) {
      writeFavorites(modelOnly.slice(0, 200));
    }
  } catch {
    /* quota / private mode */
  }
  return images;
}

function communityImageFilename(item) {
  const src = String(item?.url || item?.thumbnailUrl || "");
  const match = src.toLowerCase().match(/\.([a-z0-9]{2,5})(?:\?|#|$)/);
  const raw = match ? match[1] : "jpg";
  const ext = raw === "jpeg" ? "jpg" : raw;
  const id = String(item?.id || "image").replace(/[^a-z0-9-]/gi, "").slice(0, 16) || "image";
  return `civitai-${id}.${ext}`;
}

function communityImageFavorite(item, ctx, origin) {
  const resources = (item?.resources || [])
    .map(slimCommunityResource)
    .filter(Boolean)
    .slice(0, 32);
  const missingResources = (item?.missingResources || [])
    .map(slimCommunityResource)
    .filter(Boolean)
    .slice(0, 32);
  const prompt = String(item?.prompt || "").slice(0, 4000);
  const negative = String(item?.negativePrompt || item?.negative || "").slice(0, 4000);
  const sampler = item?.sampler ?? item?.meta?.sampler ?? null;
  const steps = item?.steps ?? item?.meta?.steps ?? null;
  const cfg = item?.cfg ?? item?.meta?.cfg ?? null;
  const seed = item?.seed ?? item?.meta?.seed ?? null;
  const clipSkip = item?.clipSkip ?? item?.meta?.clipSkip ?? null;
  const size = item?.size || item?.meta?.size || null;
  return {
    kind: "community-image",
    id: item.id,
    url: item.url || item.thumbnailUrl || "",
    thumbnailUrl: item.thumbnailUrl || item.url || "",
    mediaType: item.mediaType || item.type || null,
    prompt,
    negativePrompt: negative,
    negative,
    sampler,
    steps,
    cfg,
    seed,
    clipSkip,
    size,
    meta: { sampler, steps, cfg, seed, clipSkip, size },
    nsfw: Boolean(item.nsfw),
    civitaiUrl: item.civitaiUrl || null,
    checkpoint: item.checkpoint || null,
    resources,
    missingResources,
    modelId: ctx?.modelId ?? item.modelId ?? null,
    modelVersionId:
      ctx?.modelVersionId ?? item.modelVersionId ?? item.modelVersionIds?.[0] ?? null,
    modelName: ctx?.name || item.modelName || null,
    fallbackCheckpoint: origin || item.fallbackCheckpoint || null,
  };
}

/** Clipboard copy of prompt + negative. Returns false when there is nothing to copy. */
async function copyCommunityInput(item) {
  const prompt = String(item?.prompt || "").trim();
  const negative = String(item?.negativePrompt || item?.negative || "").trim();
  const text = [prompt, negative ? `Negative: ${negative}` : ""].filter(Boolean).join("\n\n");
  if (!text) return false;
  if (!navigator.clipboard?.writeText) throw new Error("Clipboard is not available.");
  await navigator.clipboard.writeText(text);
  return true;
}

/** Human-readable byte size for storage meters (Worker tab). */
function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let x = v;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  const digits = i === 0 ? 0 : x >= 10 ? 1 : 2;
  return `${x.toFixed(digits)} ${units[i]}`;
}

/** Compact used/total progress bar (gallery PVC + worker models). */
function StorageMeter({ label, disk, fallbackHint }) {
  const used = disk?.usedBytes;
  const total = disk?.totalBytes;
  const free = disk?.freeBytes;
  const pct =
    typeof disk?.usedPercent === "number"
      ? Math.min(100, Math.max(0, Math.round(disk.usedPercent)))
      : typeof used === "number" && typeof total === "number" && total > 0
        ? Math.min(100, Math.round((used / total) * 100))
        : null;
  const meta =
    pct != null && typeof used === "number" && typeof total === "number"
      ? `${formatBytes(used)} / ${formatBytes(total)} (${pct}%)${
          typeof free === "number" ? ` · ${formatBytes(free)} free` : ""
        }`
      : fallbackHint || "n/a";
  return (
    <div className="worker-vram worker-disk" title={disk?.path || undefined}>
      <div className="worker-vram-meta">
        <span>{label}</span>
        <span>{meta}</span>
      </div>
      <div
        className="worker-vram-bar"
        role="progressbar"
        aria-label={label}
        aria-valuenow={pct ?? 0}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="worker-vram-fill" style={{ width: `${pct ?? 0}%` }} />
      </div>
    </div>
  );
}

function formatStat(n) {
  if (n == null || Number.isNaN(Number(n))) return null;
  const v = Number(n);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

/** Format OpenRouter USD credit amounts for the Metrics tab. */
function fmtUsd(n) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  const abs = Math.abs(v);
  const digits = abs >= 100 ? 2 : abs >= 1 ? 3 : 4;
  return `$${v.toFixed(digits)}`;
}

function readStoredTheme() {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    /* ignore */
  }
  return null;
}

function readHelpHash() {
  try {
    const h = String(window.location.hash || "").replace(/^#/, "");
    if (h.startsWith("help-")) return h;
  } catch {
    /* ignore */
  }
  return null;
}

function readStoredTab() {
  try {
    if (readHelpHash()) return "help";
    const v = localStorage.getItem(TAB_STORAGE_KEY);
    if (v === "styles" || v === "civitai") return "agent";
    if (STUDIO_TABS.includes(v)) return v;
  } catch {
    /* ignore */
  }
  return "gallery";
}

function persistTab(tab) {
  try {
    if (STUDIO_TABS.includes(tab)) localStorage.setItem(TAB_STORAGE_KEY, tab);
  } catch {
    /* ignore */
  }
}

function readStoredCivitaiSubview() {
  try {
    const v = localStorage.getItem(CIVITAI_SUBVIEW_STORAGE_KEY);
    if (CIVITAI_SUBVIEWS.includes(v)) return v;
  } catch {
    /* ignore */
  }
  return "search";
}

function persistCivitaiSubview(subview) {
  try {
    if (CIVITAI_SUBVIEWS.includes(subview)) {
      localStorage.setItem(CIVITAI_SUBVIEW_STORAGE_KEY, subview);
    }
  } catch {
    /* ignore */
  }
}

function systemTheme() {
  try {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** Saved `freya.theme` wins; otherwise follow `prefers-color-scheme`. */
function resolveInitialTheme() {
  const fromDom = document.documentElement.dataset.theme;
  if (fromDom === "light" || fromDom === "dark") return fromDom;
  return readStoredTheme() || systemTheme();
}

const MODE_HINTS = {
  plan: "Plan — Freya proposes tool calls (generate/install). Confirm before they run.",
  auto: "Auto — Freya runs tools when the draft is ready; asks when installs are ambiguous.",
  yolo: "YOLO — Same draft judgment as Auto (interviews when incomplete); when ready, runs installs/generates without Confirm or multi-install pause.",
};

/** Auto-only placeholders until live lists arrive from GET /v1/models. */
const AUTO_AGENT = { id: "auto", label: "Auto", short: "Auto" };
const UPSTREAM_ROUTER_ID = "openrouter/auto";
const AUTO_IMAGE = { id: "auto", label: "Auto", short: "Auto" };
const AUTO_VIDEO = { id: "auto", label: "Auto", short: "Auto" };
const PLACEHOLDER_VIDEO_MODELS = [AUTO_VIDEO];

function artifactMime(item) {
  return (
    item?.mime ||
    item?.meta?.mime ||
    (typeof item?.filename === "string" && item.filename.endsWith(".mp4")
      ? "video/mp4"
      : typeof item?.filename === "string" && item.filename.endsWith(".webm")
        ? "video/webm"
        : typeof item?.filename === "string" && item.filename.endsWith(".mov")
          ? "video/quicktime"
          : typeof item?.filename === "string" && item.filename.endsWith(".gif")
            ? "image/gif"
            : item?.mediaType === "video"
              ? "video/mp4"
              : "")
  );
}

function mediaSrc(item, src) {
  return String(src || item?.url || "").toLowerCase().split("#")[0];
}

function isGifArtifact(item, src) {
  const m = String(artifactMime(item) || "").toLowerCase();
  if (m.includes("gif")) return true;
  const s = mediaSrc(item, src);
  if (s.startsWith("data:image/gif")) return true;
  return /\.gif(\?|$)/.test(s);
}

function urlLooksLikeVideo(src) {
  const s = String(src || "")
    .toLowerCase()
    .split("#")[0];
  return /\.mp4(\?|$)/.test(s) || /\.webm(\?|$)/.test(s) || /\.mov(\?|$)/.test(s);
}

function urlLooksLikeStill(src) {
  const s = String(src || "")
    .toLowerCase()
    .split("#")[0];
  return /\.(jpe?g|png|webp|gif|avif)(\?|$)/.test(s);
}

function isVideoArtifact(item, src) {
  if (isGifArtifact(item, src)) return false;
  const s = mediaSrc(item, src);
  // URL extension wins: mediaType=video must not force <video> on a jpeg poster src.
  if (urlLooksLikeVideo(s)) return true;
  if (urlLooksLikeStill(s)) return false;
  const kind = String(item?.mediaType || item?.type || "").toLowerCase();
  if (kind === "video") return true;
  const m = String(artifactMime(item) || "").toLowerCase();
  return m.includes("mp4") || m.includes("webm") || m.includes("quicktime") || m.startsWith("video/");
}

function communityPreviewSrc(item) {
  const url = String(item?.url || "");
  const thumb = String(item?.thumbnailUrl || "");
  // Prefer an actual video candidate — do not fall back to a still when only the thumb is video.
  const videoCandidate = [url, thumb].find((s) => s && isVideoArtifact(item, s));
  if (videoCandidate) return civitaiStudioMediaSrc(videoCandidate);
  const still = [thumb, url].find((s) => s && !isVideoArtifact(item, s));
  return still || thumb || url;
}

/** Still poster for community video when Civitai sends a separate image preview. */
function communityVideoPoster(item) {
  const candidates = [item?.thumbnailUrl, item?.url, ...(item?.imageUrls || [])].filter(Boolean);
  const hasVideo = candidates.some((s) => isVideoArtifact(item, s));
  if (!hasVideo) return undefined;
  const still = candidates.find((s) => !isVideoArtifact(item, s));
  return still || undefined;
}

/** Model card / detail preview from a raw Civitai URL (may be mp4 or still). */
function civitaiMediaFromUrl(url, extras = {}) {
  const src = String(url || "").trim();
  if (!src) return null;
  const video = urlLooksLikeVideo(src);
  return {
    url: src,
    thumbnailUrl: extras.thumbnailUrl || (video ? "" : src),
    mediaType: video ? "video" : "image",
    imageUrls: extras.imageUrls || [],
  };
}

/** Civitai community gallery: gif/stills in img; MP4/WebM/MOV in video. */
function CommunityMedia({ item, variant = "tile", className, alt = "" }) {
  const src = communityPreviewSrc(item);
  if (!src) {
    return variant === "tile" ? (
      <span className="agent-gallery-thumb-empty" />
    ) : (
      <div className="lora-card-thumb-fallback">No preview</div>
    );
  }
  if (isGifArtifact(item, src)) {
    return <img className={className} src={src} alt={alt} />;
  }
  if (isVideoArtifact(item, src)) {
    const poster = communityVideoPoster(item);
    return (
      <video
        className={className}
        src={src}
        crossOrigin="anonymous"
        poster={poster ? civitaiStudioMediaSrc(poster) : undefined}
        muted
        loop
        playsInline
        autoPlay
        preload="auto"
        controls={variant === "modal"}
        aria-label={variant === "modal" ? alt || "Community video" : undefined}
      />
    );
  }
  return <img className={className} src={src} alt={alt} />;
}

/** Gallery / chat media: animated gif and stills use img; MP4/WebM use video. */
function MediaFigure({ item, src, alt, className }) {
  if (isGifArtifact(item, src)) {
    return <img className={className} src={src} alt={alt || ""} />;
  }
  if (isVideoArtifact(item, src)) {
    return (
      <video
        className={className}
        src={src}
        controls
        playsInline
        loop
        muted
        autoPlay
        preload="auto"
        aria-label={alt || "Generated video"}
      />
    );
  }
  return <img className={className} src={src} alt={alt || ""} />;
}
const AUTO_ROUTER = { id: "auto", label: "Auto", short: "Auto" };
const PLACEHOLDER_AGENT_MODELS = [AUTO_AGENT];
const PLACEHOLDER_IMAGE_MODELS = [AUTO_IMAGE];
/** @type {{ id: string, label: string, short: string }[]} */
const EMPTY_VIDEO_CATALOG = PLACEHOLDER_VIDEO_MODELS;
const PLACEHOLDER_ROUTER_MODELS = [AUTO_ROUTER];
const MODELS_API_HINT = "LLM API access needed to list models";
const AUTH_SIGN_IN_HINT = "Sign in required";
const OPENROUTER_HINT = "OpenRouter key required";
/** Debounce before auto-saving privacy/alignment so `/v1/models` pickers can refresh. */
const PREFS_MODELS_DEBOUNCE_MS = 400;
/** Debounce before auto-saving pasted API keys (empty = leave on-file key alone). */
const API_KEYS_DEBOUNCE_MS = 600;

/** Normalize chat-provider checkbox prefs (unchecked = excluded). */
function normalizeChatProviders(raw) {
  const cp = raw && typeof raw === "object" ? raw : {};
  const excluded = Array.isArray(cp.excluded)
    ? [...new Set(cp.excluded.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))].sort()
    : [];
  let legacyOnly = null;
  if (Array.isArray(cp.legacyOnly) && cp.legacyOnly.length) {
    legacyOnly = [
      ...new Set(cp.legacyOnly.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean)),
    ].sort();
  }
  return { excluded, legacyOnly };
}

/** Normalize privacy + alignment for PUT / fingerprint (catalog-affecting prefs). */
function privacyAlignmentSnapshot({
  privacyZdr,
  privacyDataCollection,
  chatProviders,
  modelAlignment,
  allowNsfwLocal,
  instructionTone,
  autoFallbacks,
}) {
  return {
    privacy: {
      zeroDataRetention: Boolean(privacyZdr),
      dataCollection: privacyDataCollection === "deny" ? "deny" : "allow",
      chatProviders: normalizeChatProviders(chatProviders),
    },
    alignment: {
      modelAlignment: String(modelAlignment || "balanced").trim() || "balanced",
      allowNsfwLocal: Boolean(allowNsfwLocal),
      instructionTone: String(instructionTone || "warm").trim() || "warm",
    },
    autoFallbacks: normalizeAutoFallbacks(autoFallbacks),
  };
}

function privacyAlignmentFromSettings(st) {
  const p = st?.privacy || {};
  const a = st?.alignment || {};
  // Migrate any leftover free-text fields from older API responses.
  let chatProviders = normalizeChatProviders(p.chatProviders);
  if (
    !chatProviders.excluded.length &&
    !chatProviders.legacyOnly &&
    (typeof p.providerIgnore === "string" || typeof p.providerOnly === "string")
  ) {
    const ignore = String(p.providerIgnore || "")
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const only = String(p.providerOnly || "")
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    chatProviders = normalizeChatProviders({
      excluded: ignore,
      legacyOnly: only.length ? only : null,
    });
  }
  return privacyAlignmentSnapshot({
    privacyZdr: Boolean(p.zeroDataRetention),
    privacyDataCollection: p.dataCollection === "deny" ? "deny" : "allow",
    chatProviders,
    modelAlignment:
      typeof a.modelAlignment === "string" && a.modelAlignment.trim()
        ? a.modelAlignment.trim()
        : "balanced",
    allowNsfwLocal: Boolean(a.allowNsfwLocal),
    instructionTone:
      typeof a.instructionTone === "string" && a.instructionTone.trim()
        ? a.instructionTone.trim()
        : "warm",
    autoFallbacks: st?.autoFallbacks,
  });
}

/** Checked = included in chat picker. */
function chatProviderIsChecked(slug, chatProviders) {
  const v = String(slug || "").trim().toLowerCase();
  if (!v) return false;
  const cp = normalizeChatProviders(chatProviders);
  if (cp.legacyOnly) return cp.legacyOnly.includes(v);
  return !cp.excluded.includes(v);
}

/** Build prefs after toggling one vendor checkbox (clears legacy-only include). */
function chatProvidersAfterToggle(available, chatProviders, slug, checked) {
  const list = Array.isArray(available) ? available : [];
  const nextChecked = new Set();
  for (const s of list) {
    const v = String(s || "").trim().toLowerCase();
    if (!v) continue;
    if (chatProviderIsChecked(v, chatProviders)) nextChecked.add(v);
  }
  const target = String(slug || "").trim().toLowerCase();
  if (target) {
    if (checked) nextChecked.add(target);
    else nextChecked.delete(target);
  }
  const excluded = list
    .map((s) => String(s || "").trim().toLowerCase())
    .filter((v) => v && !nextChecked.has(v))
    .sort();
  return normalizeChatProviders({ excluded, legacyOnly: null });
}

function chatProvidersSelectAll(available, allChecked) {
  const list = (Array.isArray(available) ? available : [])
    .map((s) => String(s || "").trim().toLowerCase())
    .filter(Boolean)
    .sort();
  if (allChecked) return normalizeChatProviders({ excluded: [], legacyOnly: null });
  return normalizeChatProviders({ excluded: list, legacyOnly: null });
}

function privacyAlignmentFingerprint(snap) {
  return JSON.stringify(snap);
}

function shortFromName(name, id) {
  let s = String(name || id || "").trim();
  const colon = s.indexOf(": ");
  if (colon > 0 && colon < 32) s = s.slice(colon + 2).trim();
  if (s.length > 22) s = `${s.slice(0, 20)}…`;
  return s || id;
}

/** OpenRouter vendor slug: id prefix before `/` (e.g. `openai/gpt-5.2` → `openai`). */
function modelVendor(id) {
  const s = String(id || "");
  const slash = s.indexOf("/");
  return slash > 0 ? s.slice(0, slash).toLowerCase() : s.toLowerCase();
}

/** Sort catalog rows by vendor, then display name, then id. */
function cmpModelVendorName(a, b) {
  const va = modelVendor(a.id);
  const vb = modelVendor(b.id);
  if (va !== vb) return va < vb ? -1 : 1;
  const na = String(a.label || a.name || a.id || "").toLowerCase();
  const nb = String(b.label || b.name || b.id || "").toLowerCase();
  if (na !== nb) return na < nb ? -1 : 1;
  const ia = String(a.id || "").toLowerCase();
  const ib = String(b.id || "").toLowerCase();
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

/** Map API catalog rows → CompactMenu options; Auto first, rest vendor → name. */
function catalogToOptions(items, { auto }) {
  const mapped = (Array.isArray(items) ? items : [])
    .filter((m) => m && m.id)
    .map((m) => ({
      id: m.id,
      label:
        m.id === UPSTREAM_ROUTER_ID
          ? "OpenRouter router (upstream)"
          : m.name || m.id,
      short:
        m.id === UPSTREAM_ROUTER_ID
          ? "OR router"
          : shortFromName(m.name, m.id),
    }))
    .sort(cmpModelVendorName);
  if (!mapped.length) return [auto];
  return [auto, ...mapped];
}

function ensureSelectedOption(list, id) {
  if (!id || list.some((m) => m.id === id)) return list;
  return [...list, { id, label: id, short: shortFromName(id, id) }];
}

const emptyDraft = () => ({
  status: "idle",
  modality: "picture",
  prompt: "",
  enhance: null,
  meta: {},
  loras: [],
  baseModel: null,
  styleRef: null,
  backend: "auto",
  lastArtifactId: null,
  interview: { answered: [], pending: [], notes: null },
});

const emptySession = () => ({
  goal: "",
  subject: "",
  summary: "",
  pinnedLoras: [],
  turns: [],
  messages: [],
  sessionNote: "",
  draft: emptyDraft(),
});

function normalizeDraft(raw) {
  const base = emptyDraft();
  if (!raw || typeof raw !== "object") return base;
  const interview =
    raw.interview && typeof raw.interview === "object"
      ? {
          answered: Array.isArray(raw.interview.answered) ? raw.interview.answered : [],
          pending: Array.isArray(raw.interview.pending) ? raw.interview.pending : [],
          notes: raw.interview.notes || null,
        }
      : base.interview;
  return {
    ...base,
    status: typeof raw.status === "string" && raw.status ? raw.status : base.status,
    modality: typeof raw.modality === "string" && raw.modality ? raw.modality : base.modality,
    prompt: typeof raw.prompt === "string" ? raw.prompt : "",
    enhance: raw.enhance || null,
    meta: raw.meta && typeof raw.meta === "object" ? raw.meta : {},
    loras: Array.isArray(raw.loras) ? raw.loras : [],
    baseModel: raw.baseModel || null,
    styleRef: raw.styleRef || null,
    backend: typeof raw.backend === "string" && raw.backend ? raw.backend : "auto",
    lastArtifactId: raw.lastArtifactId || null,
    interview,
  };
}

const BLANK_GEN_META = {
  sampler: "",
  cfg: "",
  steps: "",
  clipSkip: "",
  negativePrompt: "",
  seed: "",
  size: "",
  quantity: 1,
  source: "",
  sourceLabel: "",
  locked: false,
  lastSeed: null,
  samplerApplied: "",
  samplerNote: "",
  clipSkipApplied: null,
  enhance: "",
};

/** Normalize persisted session: promote legacy turns into chat messages. */
function normalizeSession(raw) {
  if (!raw || typeof raw !== "object") return emptySession();
  const pinnedLoras = Array.isArray(raw.pinnedLoras) ? raw.pinnedLoras : [];
  const turns = Array.isArray(raw.turns) ? raw.turns : [];
  let messages = Array.isArray(raw.messages) ? raw.messages : [];
  if (!messages.length && turns.length) {
    messages = turns
      .slice()
      .reverse()
      .flatMap((t) => {
        const at = t.at || new Date().toISOString();
        const out = [{ role: "user", content: t.prompt || "", at }];
        if (t.artifactIds?.length) {
          out.push({
            role: "assistant",
            content: `Generated ${t.artifactIds.length} image${t.artifactIds.length === 1 ? "" : "s"}.`,
            at,
            artifactIds: t.artifactIds,
          });
        }
        return out;
      });
  }
  const subject = typeof raw.subject === "string" ? raw.subject.trim() : "";
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  return {
    goal: raw.goal || "",
    subject,
    summary,
    pinnedLoras,
    turns,
    messages,
    sessionNote: raw.sessionNote || "",
    draft: normalizeDraft(raw.draft),
  };
}

function makeSessionId() {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Short subject + one-line summary from goal/prompt (until AI fills them). */
function deriveSessionSubjectSummary(text) {
  const raw = String(text || "").trim().replace(/\s+/g, " ");
  if (!raw) return { subject: "", summary: "" };
  const words = raw.split(" ");
  let subject;
  if (words.length <= 6) {
    subject = raw.length > 40 ? `${raw.slice(0, 40).trim()}…` : raw;
  } else {
    subject = words.slice(0, 5).join(" ");
    if (subject.length > 40) subject = `${subject.slice(0, 40).trim()}…`;
  }
  const remainder = raw.slice(subject.replace(/…$/, "").length).replace(/^[\s—\-–,.:;]+/, "").trim();
  let summary = remainder || raw;
  if (summary.length > 72) summary = `${summary.slice(0, 72).trim()}…`;
  return { subject, summary };
}

function sessionSubjectSummary(prompt, session) {
  const storedSubject = (session?.subject || "").trim();
  const storedSummary = (session?.summary || "").trim();
  if (storedSubject) {
    return {
      subject: storedSubject,
      summary: storedSummary,
      tooltip: storedSummary ? `${storedSubject} — ${storedSummary}` : storedSubject,
    };
  }
  const derived = deriveSessionSubjectSummary(session?.goal || prompt || "");
  if (!derived.subject) {
    return { subject: "Untitled session", summary: "", tooltip: "Untitled session" };
  }
  return {
    subject: derived.subject,
    summary: derived.summary,
    tooltip: derived.summary
      ? `${derived.subject} — ${derived.summary}`
      : derived.subject,
  };
}

/** List title (clamped in CSS); prefer stored subject, else derived. */
function sessionTitleFrom(prompt, session) {
  return sessionSubjectSummary(prompt, session).subject;
}

/** Fill subject/summary once when goal lands or first assistant reply arrives. */
function withSessionSubjectSummary(session, promptHint) {
  const prev = session && typeof session === "object" ? session : emptySession();
  if ((prev.subject || "").trim()) return prev;
  const derived = deriveSessionSubjectSummary(prev.goal || promptHint || "");
  if (!derived.subject) return prev;
  return { ...prev, subject: derived.subject, summary: derived.summary };
}

function sessionImageCount(entry) {
  const fromTurns = (entry?.session?.turns || []).reduce(
    (n, t) => n + (t.artifactIds?.length || 0),
    0,
  );
  if (fromTurns) return fromTurns;
  const results = entry?.results;
  if (Array.isArray(results) && results.length) return results.length;
  return entry?.result ? 1 : 0;
}

function relativeTime(iso) {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const sec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (sec < 45) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.floor(hr / 24);
  return `${d}d ago`;
}

function SessionRow({
  title,
  summary,
  tooltip,
  updatedAt,
  createdAt,
  imageCount,
  active,
  archived,
  confirming,
  onOpen,
  onArchive,
  onUnarchive,
  onAskDelete,
  onConfirmDelete,
  onCancelDelete,
}) {
  return (
    <li className={`session-row${active ? " is-active" : ""}`}>
      <button
        type="button"
        role="option"
        aria-selected={active}
        className={`session-item${active ? " active" : ""}`}
        title={tooltip || title}
        onClick={() => {
          onCancelDelete();
          onOpen();
        }}
      >
        <span className="session-item-title" title={tooltip || title}>
          {title}
        </span>
        {summary ? <span className="session-item-summary">{summary}</span> : null}
        <span className="session-item-meta">
          <time dateTime={updatedAt || createdAt}>{relativeTime(updatedAt || createdAt)}</time>
          {imageCount > 0 && (
            <span>
              {imageCount} img{imageCount === 1 ? "" : "s"}
            </span>
          )}
        </span>
      </button>
      <div className={`session-row-actions${confirming ? " is-confirm" : ""}`}>
        {confirming ? (
          <>
            <button
              type="button"
              className="ghost danger-ghost session-confirm"
              title="Delete this session"
              aria-label="Confirm delete"
              onClick={onConfirmDelete}
            >
              Delete?
            </button>
            <button
              type="button"
              className="ghost session-confirm"
              title="Cancel"
              aria-label="Cancel delete"
              onClick={onCancelDelete}
            >
              No
            </button>
          </>
        ) : (
          <>
            {archived ? (
              <button
                type="button"
                className="ghost icon-btn"
                title="Unarchive"
                aria-label="Unarchive session"
                onClick={onUnarchive}
              >
                <IconUnarchive />
              </button>
            ) : (
              <button
                type="button"
                className="ghost icon-btn"
                title="Archive"
                aria-label="Archive session"
                onClick={onArchive}
              >
                <IconArchive />
              </button>
            )}
            <button
              type="button"
              className="ghost danger-ghost icon-btn"
              title="Delete"
              aria-label="Delete session"
              onClick={onAskDelete}
            >
              <IconTrash />
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function blankSessionEntry(id = makeSessionId()) {
  const now = new Date().toISOString();
  return {
    id,
    title: "Untitled session",
    createdAt: now,
    updatedAt: now,
    prompt: "",
    session: emptySession(),
    ideas: [],
    suggestedLoras: [],
    suggestNote: "",
    civitaiQuery: "",
    result: null,
    results: [],
    modelBrief: "",
    pendingPlan: null,
    pendingQuestion: null,
    sessionLog: [],
  };
}

function readStoredSidebarOpen() {
  try {
    const v = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (v === "0" || v === "false") return false;
    if (v === "1" || v === "true") return true;
  } catch {
    /* ignore */
  }
  return true;
}

function readStoredWorkspaceSplit() {
  try {
    const n = Number(localStorage.getItem(WORKSPACE_SPLIT_STORAGE_KEY));
    if (Number.isFinite(n) && n >= 15 && n <= 85) return n;
  } catch {
    /* ignore */
  }
  return WORKSPACE_SPLIT_DEFAULT;
}

function persistWorkspaceSplit(pct) {
  try {
    localStorage.setItem(WORKSPACE_SPLIT_STORAGE_KEY, String(Math.round(pct * 10) / 10));
  } catch {
    /* ignore */
  }
}

function readStoredSessions() {
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.sessions) || !parsed.sessions.length) return null;
    return {
      activeId: parsed.activeId || parsed.sessions[0].id,
      sessions: parsed.sessions,
    };
  } catch {
    /* ignore */
  }
  return null;
}

function persistSessionsStore(activeId, sessions) {
  try {
    localStorage.setItem(
      SESSIONS_STORAGE_KEY,
      JSON.stringify({ activeId, sessions }),
    );
  } catch {
    /* ignore */
  }
}

function loraKey(l) {
  if (l?.path) return `path:${l.path}`;
  return String(l.id ?? l.name);
}

/** Session pin is for LoRAs / adapters / embeddings — never checkpoints or VAE. */
function isPinnableAsset(item) {
  if (!item) return false;
  const path = String(item.path || "");
  if (path.startsWith("checkpoints/") || path.startsWith("vae/")) return false;
  const t = String(item.modelType || item.kind || "").toLowerCase().replace(/[\s_-]/g, "");
  if (!t) {
    // Search cards without type default to LoRA-like; path-based rows need a folder hint.
    if (path.startsWith("loras/") || path.startsWith("embeddings/")) return true;
    return !path;
  }
  if (["checkpoint", "vae", "model"].includes(t)) return false;
  return [
    "lora",
    "locon",
    "dora",
    "lycoris",
    "textualinversion",
    "embedding",
    "hypernet",
    "hypernetwork",
  ].includes(t);
}

/** Stable fingerprint so poll refreshes skip setState when nothing meaningful changed. */
function installedListFingerprint(list) {
  return (list || [])
    .map(
      (a) =>
        `${a.path || ""}|${a.thumbnailUrl || ""}|${a.modelId ?? ""}|${a.versionId ?? ""}|${a.sizeBytes ?? ""}`,
    )
    .join("\n");
}

function downloadJobsFingerprint(jobs) {
  return (jobs || [])
    .map(
      (j) =>
        `${j.id}|${j.status}|${j.percent ?? ""}|${j.bytesDone ?? ""}|${j.error || ""}`,
    )
    .join("\n");
}

/** Civitai model id for detail fetch — never treat installed file-stem `id` as Civitai. */
function resolveCivitaiModelId(item) {
  if (!item) return null;
  const explicit = item.modelId ?? item.civitaiModelId;
  if (explicit != null && explicit !== "") {
    const n = Number(explicit);
    if (Number.isFinite(n) && n > 0) return n;
    return explicit;
  }
  // Search / favorites cards use numeric Civitai ids; installed rows have `path`.
  if (item.path) return null;
  if (item.id != null && /^\d+$/.test(String(item.id))) return Number(item.id);
  return null;
}

function normalizeCivitaiFavoriteUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s.startsWith("http") ? s : `https://${s}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const modelMatch = u.pathname.match(/\/models\/(\d+)/i);
    if (modelMatch) return `${host}/models/${modelMatch[1]}`;
    return `${host}${u.pathname.replace(/\/$/, "")}`.toLowerCase();
  } catch {
    return s.toLowerCase().split(/[?#]/)[0];
  }
}

/** Stable keys for Civitai model-card favorites (not community images). */
function favoriteAssetKeys(item) {
  if (!item || item.kind === "community-image") return [];
  const keys = [];
  const modelId = resolveCivitaiModelId(item);
  if (modelId != null && String(modelId).trim() !== "") keys.push(`model:${modelId}`);
  const vid = item.versionId ?? item.modelVersionId;
  const vn = Number(vid);
  if (Number.isFinite(vn) && vn > 0) keys.push(`ver:${vn}`);
  if (item.path) keys.push(`path:${item.path}`);
  const pageUrl = normalizeCivitaiFavoriteUrl(
    item.civitaiUrl ||
      (modelId != null ? `https://civitai.com/models/${modelId}` : ""),
  );
  if (pageUrl) keys.push(`url:${pageUrl}`);
  keys.push(`card:${loraKey(item)}`);
  return keys;
}

function favoriteAssetsMatch(a, b) {
  if (!a || !b) return false;
  const setB = new Set(favoriteAssetKeys(b));
  return favoriteAssetKeys(a).some((k) => setB.has(k));
}

function dedupeFavoriteAssets(list) {
  const seen = new Set();
  const out = [];
  for (const item of list || []) {
    if (!item || item.kind === "community-image") continue;
    const keys = favoriteAssetKeys(item);
    if (!keys.length) continue;
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    out.push(item);
  }
  return out;
}

/** Parse Civitai nsfwLevel (number or label) → numeric browsing level. */
function civitaiNsfwLevelNumber(level) {
  if (level == null || level === "") return null;
  const n = Number(level);
  if (Number.isFinite(n)) return n;
  const label = String(level).trim().toLowerCase();
  if (!label || label === "none" || label === "pg" || label === "sfw") return 1;
  if (label === "soft" || label === "pg13" || label === "pg-13") return 2;
  if (label === "mature" || label === "r") return 4;
  if (label === "x") return 8;
  if (label === "xxx") return 16;
  return null;
}

/**
 * Page host only: Soft (2–3) stays on .com; Mature/X (level ≥ 4) → .red.
 * Do not use card `nsfw` (hide-NSFW filter flag — true for Soft too).
 * A saved civitaiUrl host always wins over heuristics.
 */
function modelPageIsNsfw(item, version) {
  if (!item && !version) return false;
  // Favorites/Installed: honor a stored page URL when present.
  const raw = item?.civitaiUrl;
  if (raw) {
    try {
      const host = new URL(String(raw)).hostname.toLowerCase();
      if (host === "civitai.red" || host.endsWith(".civitai.red")) return true;
      if (host === "civitai.com" || host.endsWith(".civitai.com")) return false;
    } catch {
      /* fall through */
    }
  }
  return [item?.nsfwLevel, version?.nsfwLevel].some((level) => {
    const n = civitaiNsfwLevelNumber(level);
    return n != null && n >= 4;
  });
}

/** Origin host from a civitai.com / civitai.red URL, or null. */
function civitaiHostFromUrl(raw) {
  if (!raw) return null;
  try {
    const hostName = new URL(String(raw)).hostname.toLowerCase();
    if (hostName === "civitai.red" || hostName.endsWith(".civitai.red")) {
      return "https://civitai.red";
    }
    if (hostName === "civitai.com" || hostName.endsWith(".civitai.com")) {
      return "https://civitai.com";
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** Model page URL, including modelVersionId when we have a version id. */
function civitaiModelPageUrl(item, versionId) {
  if (!item) return null;
  const id = resolveCivitaiModelId(item);
  const vid = versionId ?? item.versionId ?? item.modelVersionId;
  const hasVid = vid != null && vid !== "" && Number(vid) > 0;
  // Prefer the source / saved URL host so Soft .com pages are not rewritten to .red.
  const savedHost = civitaiHostFromUrl(item.civitaiUrl);
  const nsfw = modelPageIsNsfw(item, versionId ? { id: versionId } : null);
  const host = savedHost || (nsfw ? "https://civitai.red" : "https://civitai.com");
  if (id == null) {
    const raw = item.civitaiUrl;
    if (!raw) return null;
    try {
      const u = new URL(raw);
      const hostName = u.hostname.toLowerCase();
      const civitaiHost =
        hostName === "civitai.com" ||
        hostName === "civitai.red" ||
        hostName.endsWith(".civitai.com") ||
        hostName.endsWith(".civitai.red");
      if (!civitaiHost) return raw;
      u.protocol = "https:";
      u.hostname = host.replace(/^https:\/\//, "");
      if (hasVid) u.searchParams.set("modelVersionId", String(vid));
      return u.toString();
    } catch {
      return raw;
    }
  }
  let url = `${host}/models/${id}`;
  if (hasVid) url += `?modelVersionId=${encodeURIComponent(vid)}`;
  return url;
}

/** `nsfw` paints the link ember (civitai.red). `sfw` paints it blue (civitai.com). */
function civitaiLinkTone(url, item) {
  try {
    const host = new URL(String(url)).hostname.toLowerCase();
    if (host === "civitai.red" || host.endsWith(".civitai.red")) return "nsfw";
    if (host === "civitai.com" || host.endsWith(".civitai.com")) return "sfw";
  } catch {
    /* fall through to the image flag */
  }
  return modelPageIsNsfw(item) ? "nsfw" : "sfw";
}

/** Normalize stats blob for favorites / library filters. */
function assetStatsBlob(item) {
  if (!item) return null;
  if (item.stats && (item.stats.downloadCount != null || item.stats.thumbsUpCount != null)) {
    return {
      downloadCount: item.stats.downloadCount ?? null,
      thumbsUpCount: item.stats.thumbsUpCount ?? null,
    };
  }
  const downloads = item.downloadCount;
  const thumbs = item.thumbsUp ?? item.thumbsUpCount;
  if (downloads == null && thumbs == null) return null;
  return {
    downloadCount: downloads ?? null,
    thumbsUpCount: thumbs ?? null,
  };
}

/** Persistable favorite row with fields needed for filter / sort / group / link tone. */
function favoriteRecordFromItem(item, favoritedAt = new Date().toISOString()) {
  const civitaiId = resolveCivitaiModelId(item);
  // Prefer the source civitaiUrl host (.com vs .red) over heuristics.
  const pageUrl =
    civitaiModelPageUrl({
      ...item,
      civitaiUrl: item.civitaiUrl || null,
    }) ||
    item.civitaiUrl ||
    (civitaiId ? `https://civitai.com/models/${civitaiId}` : null);
  const versionCreated =
    item?.modelVersions?.find((v) => String(v?.id) === String(item?.versionId))?.createdAt ||
    item?.modelVersions?.[0]?.createdAt ||
    null;
  return {
    id: civitaiId ?? item.id,
    modelId: civitaiId ?? item.modelId ?? null,
    versionId: item.versionId ?? item.modelVersionId ?? null,
    name: item.name,
    modelType: item.modelType,
    downloadUrl: item.downloadUrl,
    thumbnailUrl: item.thumbnailUrl,
    triggerWord: item.triggerWord || item.trainedWords?.[0],
    baseModel: item.baseModel || null,
    creator: assetAuthor(item) || item.creator || "",
    nsfw: modelPageIsNsfw({ ...item, civitaiUrl: pageUrl || item.civitaiUrl }),
    nsfwLevel: item.nsfwLevel,
    civitaiUrl: pageUrl,
    trainedWords: item.trainedWords,
    tags: assetTags(item),
    stats: assetStatsBlob(item),
    publishedAt: item.publishedAt || item.createdAt || versionCreated || null,
    createdAt: item.createdAt || versionCreated || null,
    favoritedAt,
  };
}

/** Merge live Civitai detail/search fields onto a stored favorite (backfill). */
function mergeFavoriteFromLive(fav, live) {
  if (!fav || !live) return fav;
  const snap = favoriteRecordFromItem(live, fav.favoritedAt || new Date().toISOString());
  const tags = snap.tags?.length ? snap.tags : fav.tags || [];
  const stats = snap.stats || fav.stats || null;
  const next = {
    ...fav,
    name: snap.name || fav.name,
    modelType: snap.modelType || fav.modelType,
    baseModel: snap.baseModel || fav.baseModel || null,
    creator: snap.creator || fav.creator || "",
    nsfw: snap.nsfw,
    nsfwLevel: snap.nsfwLevel ?? fav.nsfwLevel,
    civitaiUrl: snap.civitaiUrl || fav.civitaiUrl || null,
    trainedWords: snap.trainedWords?.length ? snap.trainedWords : fav.trainedWords,
    tags,
    stats,
    publishedAt: snap.publishedAt || fav.publishedAt || null,
    createdAt: snap.createdAt || fav.createdAt || null,
    thumbnailUrl: fav.thumbnailUrl || snap.thumbnailUrl || null,
    downloadUrl: fav.downloadUrl || snap.downloadUrl || null,
    versionId: fav.versionId ?? snap.versionId ?? null,
    modelId: fav.modelId ?? snap.modelId ?? null,
  };
  const same =
    next.creator === fav.creator &&
    next.civitaiUrl === fav.civitaiUrl &&
    Boolean(next.nsfw) === Boolean(fav.nsfw) &&
    next.baseModel === fav.baseModel &&
    JSON.stringify(next.tags || []) === JSON.stringify(fav.tags || []) &&
    JSON.stringify(next.stats || null) === JSON.stringify(fav.stats || null) &&
    next.publishedAt === fav.publishedAt &&
    next.modelType === fav.modelType;
  return same ? fav : next;
}

function recommendedResourceCard(rec) {
  if (!rec || rec.id == null || rec.id === "") return null;
  return {
    id: rec.id,
    modelId: rec.modelId ?? rec.id,
    name: rec.name,
    modelType: rec.type || rec.modelType || "Checkpoint",
    versionId: rec.modelVersionId ?? rec.versionId ?? null,
    baseModel: rec.baseModel || null,
    nsfw: rec.nsfw === true,
    nsfwLevel: rec.nsfwLevel,
  };
}

function readStoredMode() {
  try {
    const v = localStorage.getItem(AUTOMATION_STORAGE_KEY);
    if (v === "review") return "plan";
    if (v === "approve") return "auto";
    if (AUTOMATION_MODES.includes(v)) return v;
  } catch {
    /* ignore */
  }
  return "auto";
}

function readStoredModels() {
  try {
    const raw = localStorage.getItem(MODELS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      let agent =
        typeof parsed.agentModel === "string" && parsed.agentModel.trim()
          ? parsed.agentModel.trim()
          : AUTO_AGENT.id;
      // Old Auto sentinel was the upstream router. Migrate once so Auto is internal.
      try {
        if (!localStorage.getItem("freya.migratedUpstreamAuto")) {
          if (agent === UPSTREAM_ROUTER_ID) agent = AUTO_AGENT.id;
          localStorage.setItem("freya.migratedUpstreamAuto", "1");
        }
      } catch {
        /* ignore */
      }
      const image =
        typeof parsed.imageModel === "string" && parsed.imageModel.trim()
          ? parsed.imageModel.trim()
          : AUTO_IMAGE.id;
      const router =
        typeof parsed.routerModel === "string" && parsed.routerModel.trim()
          ? parsed.routerModel.trim()
          : AUTO_ROUTER.id;
      const video =
        typeof parsed.videoModel === "string" && parsed.videoModel.trim()
          ? parsed.videoModel.trim()
          : AUTO_VIDEO.id;
      return { agentModel: agent, imageModel: image, routerModel: router, videoModel: video };
    }
  } catch {
    /* ignore */
  }
  return {
    agentModel: AUTO_AGENT.id,
    imageModel: AUTO_IMAGE.id,
    routerModel: AUTO_ROUTER.id,
    videoModel: AUTO_VIDEO.id,
  };
}

function readGenerateBackend() {
  try {
    const v = localStorage.getItem(GENERATE_BACKEND_STORAGE_KEY);
    if (v === "local" || v === "cloud") return v;
  } catch {
    /* ignore */
  }
  return "cloud";
}

function persistGenerateBackend(value) {
  try {
    localStorage.setItem(GENERATE_BACKEND_STORAGE_KEY, value);
  } catch {
    /* ignore */
  }
}

function artifactExt(item, src) {
  const named = String(item?.filename || "");
  const fromName = named.match(/\.([a-z0-9]{2,5})$/i);
  if (fromName) return fromName[1].toLowerCase();
  const m = String(artifactMime(item) || "").toLowerCase();
  if (m.includes("webp")) return "webp";
  if (m.includes("gif")) return "gif";
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webm")) return "webm";
  if (m.includes("mp4") || m.includes("video")) return "mp4";
  if (m.includes("png")) return "png";
  const s = String(src || "").toLowerCase();
  if (s.includes(".webp")) return "webp";
  if (s.includes(".gif")) return "gif";
  if (s.includes(".mp4")) return "mp4";
  if (s.includes(".webm")) return "webm";
  if (isVideoArtifact(item)) return "mp4";
  if (isGifArtifact(item)) return "gif";
  return "png";
}

function artifactFilename(item, src) {
  const existing = String(item?.filename || "");
  if (existing && !existing.includes("/") && !existing.includes("\\")) return existing;
  const id =
    String(item?.id || item?.artifactId || "image")
      .replace(/[^a-z0-9-]/gi, "")
      .slice(0, 8) || "image";
  const slug = String(item?.prompt || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `${slug ? `freya-${slug}-${id}` : `freya-${id}`}.${artifactExt(item, src)}`;
}

/** Save the gallery/artifact bytes. Does not open a tab. */
async function downloadArtifact(src, item) {
  const filename = artifactFilename(item, src);
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function installableLoras(loras = []) {
  return (loras || []).filter((l) => l.downloadUrl || l.versionId);
}

function pickPrimaryCivitaiFile(files = []) {
  return files.find((f) => f.primary) || files[0] || null;
}

/** Dest filename extension from selected file name/format (not hardcoded safetensors). */
function fileExtFromVariant(item) {
  const name = item?.fileName || "";
  const m = String(name).match(/(\.[A-Za-z0-9]+)$/);
  if (m) return m[1].toLowerCase();
  const fmt = String(item?.fileFormat || "").toLowerCase();
  if (fmt.includes("safe")) return ".safetensors";
  if (fmt.includes("ckpt") || fmt.includes("pickl")) return ".ckpt";
  if (fmt === "pt" || fmt.includes("pytorch")) return ".pt";
  if (fmt.includes("gguf")) return ".gguf";
  return ".safetensors";
}

function formatCivitaiFileSize(file) {
  if (file?.sizeBytes != null && !Number.isNaN(Number(file.sizeBytes))) {
    const v = Number(file.sizeBytes);
    if (v >= 1024 * 1024 * 1024) return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
    if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${v} B`;
  }
  if (file?.sizeKB != null && !Number.isNaN(Number(file.sizeKB))) {
    const kb = Number(file.sizeKB);
    if (kb >= 1024 * 1024) return `${(kb / (1024 * 1024)).toFixed(2)} GB`;
    if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
    return `${Math.round(kb)} KB`;
  }
  return "";
}

/** Apply version + file selection onto a model card (updates downloadUrl / baseModel / etc.). */
function applyCivitaiVariant(model, versionId, fileId) {
  if (!model) return model;
  const versions = model.modelVersions || [];
  if (!versions.length) return model;
  const ver =
    versions.find((v) => String(v.id) === String(versionId)) ||
    versions.find((v) => String(v.id) === String(model.versionId)) ||
    versions[0];
  if (!ver) return model;
  const files = ver.files || [];
  const file =
    (fileId != null && files.find((f) => String(f.id) === String(fileId))) ||
    pickPrimaryCivitaiFile(files);
  const baseModel = ver.baseModel || model.baseModel;
  const isCheckpoint = String(model.modelType || "").toLowerCase() === "checkpoint";
  let needsBase = model.needsBase;
  if (isCheckpoint) {
    needsBase = null;
  } else if (baseModel) {
    needsBase = `Needs base model family: ${baseModel}`;
  }
  return {
    ...model,
    versionId: ver.id,
    versionName: ver.name,
    baseModel,
    downloadUrl: file?.downloadUrl || model.downloadUrl,
    fileId: file?.id ?? null,
    fileName: file?.name || null,
    fileFormat: file?.format || file?.type || null,
    trainedWords: ver.trainedWords?.length ? ver.trainedWords : model.trainedWords,
    triggerWord: ver.trainedWords?.[0] || model.triggerWord,
    imageUrls: ver.imageUrls?.length ? ver.imageUrls : model.imageUrls,
    thumbnailUrl:
      (ver.imageUrls?.length ? ver.imageUrls[0] : null) ||
      model.thumbnailUrl ||
      model.imageUrls?.[0] ||
      null,
    examplePrompt: ver.examplePrompt || model.examplePrompt,
    needsBase: needsBase || undefined,
  };
}

function modelLabel(list, id) {
  return list.find((m) => m.id === id)?.label || id;
}

function modelShortLabel(list, id) {
  const m = list.find((x) => x.id === id);
  return m?.short || m?.label || id;
}

/* Small inline glyphs (stroke = currentColor) — icons first, words in tooltips. */
const Svg = ({ children, filled = false }) => (
  <svg
    viewBox="0 0 24 24"
    width="14"
    height="14"
    fill={filled ? "currentColor" : "none"}
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
);
/** Up-arrow submit — modern chat send control (not a right-pointing “send”). */
const IconSend = () => (
  <Svg>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </Svg>
);
/** Stop in-flight chat turn — filled square (common chat abort glyph). */
const IconStop = () => (
  <Svg filled>
    <rect x="7" y="7" width="10" height="10" rx="1.5" />
  </Svg>
);
/** Plan mode — checklist / proposed steps. */
const IconPlan = () => (
  <Svg>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <path d="M4.5 6.5 5.5 7.5 7 5.5M4.5 12.5 5.5 13.5 7 11.5M4.5 18.5 5.5 19.5 7 17.5" />
  </Svg>
);
/** Auto mode — refresh / autonomous loop. */
const IconAuto = () => (
  <Svg>
    <path d="M20 12a8 8 0 1 1-2.3-5.7" />
    <path d="M20 4v5h-5" />
  </Svg>
);
/** YOLO mode — lightning / unrestricted run. */
const IconYolo = () => (
  <Svg>
    <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" />
  </Svg>
);
const MODE_ICONS = { plan: IconPlan, auto: IconAuto, yolo: IconYolo };
const IconSpinner = () => (
  <span className="icon-spin">
    <Svg>
      <path d="M12 3a9 9 0 1 0 9 9" />
    </Svg>
  </span>
);
/** Follows the pointer while a chat turn is in flight. Does not capture clicks. */
function ChatPointer() {
  const [pos, setPos] = useState({ x: -40, y: -40 });
  useEffect(() => {
    const onMove = (e) => setPos({ x: e.clientX, y: e.clientY });
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.classList.add("chat-busy");
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.classList.remove("chat-busy");
    };
  }, []);
  return (
    <span
      className="chat-pointer"
      style={{ left: pos.x, top: pos.y }}
      aria-hidden="true"
    />
  );
}
const IconBulb = () => (
  <Svg>
    <path d="M9 18h6M10 21h4" />
    <path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.1 1.1 2.2h5c.1-1.1.5-1.7 1.1-2.2A6 6 0 0 0 12 3z" />
  </Svg>
);
const IconLayers = () => (
  <Svg>
    <path d="M12 3 3 8l9 5 9-5-9-5z" />
    <path d="M3 12.5l9 5 9-5" />
  </Svg>
);
const IconSliders = () => (
  <Svg>
    <path d="M5 7h9M18 7h1M5 17h3M12 17h7" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="10" cy="17" r="2" />
  </Svg>
);
const IconAgent = () => (
  <Svg>
    <rect x="4" y="9" width="16" height="10" rx="2" />
    <path d="M12 9V5M12 5h.01M8.5 14h.01M15.5 14h.01M9.5 17h5" />
  </Svg>
);
const IconImage = () => (
  <Svg>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <circle cx="8.5" cy="10" r="1.4" />
    <path d="M21 15.5 16 11l-8.5 8" />
  </Svg>
);
/** Video modality — film frame + play triangle (distinct from Image landscape). */
const IconVideo = () => (
  <Svg>
    <rect x="2.5" y="6" width="13" height="12" rx="1.5" />
    <path d="m15.5 10 5.5-3.2v10.4L15.5 14z" />
  </Svg>
);
const IconRouter = () => (
  <Svg>
    <circle cx="6" cy="12" r="2" />
    <circle cx="18" cy="6" r="2" />
    <circle cx="18" cy="18" r="2" />
    <path d="M8 12h6M14 8.5 12 12l2 3.5" />
  </Svg>
);
const IconChevron = () => (
  <Svg>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);
const IconTrash = () => (
  <Svg>
    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
    <path d="M10 11v6M14 11v6" />
  </Svg>
);
const IconArchive = () => (
  <Svg>
    <path d="M4 7h16v4H4z" />
    <path d="M6 11v8h12v-8" />
    <path d="M10 15h4" />
  </Svg>
);
const IconUnarchive = () => (
  <Svg>
    <path d="M4 7h16v4H4z" />
    <path d="M6 11v8h12v-8" />
    <path d="M12 18V13M9.5 15.5 12 13l2.5 2.5" />
  </Svg>
);
function MediaDownload({ src, item, className, onError }) {
  if (!src) return null;
  return (
    <button
      type="button"
      className={className || "ghost icon-btn"}
      title="Download"
      aria-label="Download file"
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        downloadArtifact(src, item).catch((err) =>
          onError?.(err?.message || "Download failed"),
        );
      }}
    >
      <IconDownload />
    </button>
  );
}
const IconSessions = () => (
  <Svg>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </Svg>
);
const IconSun = () => (
  <Svg>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Svg>
);
const IconMoon = () => (
  <Svg>
    <path d="M20 13.5A8.5 8.5 0 1 1 10.5 4a6.8 6.8 0 0 0 9.5 9.5z" />
  </Svg>
);
/** Placeholder avatar until /v1/auth/me (or OIDC) exposes the signed-in identity. */
const IconUser = () => (
  <Svg>
    <circle cx="12" cy="8" r="3.5" />
    <path d="M5 19.5c1.8-3.2 4.2-4.8 7-4.8s5.2 1.6 7 4.8" />
  </Svg>
);
const IconLogout = () => (
  <Svg>
    <path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" />
    <path d="M15 16l4-4-4-4M10 12h9" />
  </Svg>
);
/** Authentik ForwardAuth outpost paths (Traefik). Login starts here; SSO lands on /v1/auth/sso. */
const AUTHENTIK_SIGN_OUT = "/outpost.goauthentik.io/sign_out";
const AUTHENTIK_START = "/outpost.goauthentik.io/start";
const SSO_CALLBACK_PATH = "/v1/auth/sso";

function readStoredUsername() {
  try {
    return (
      (typeof localStorage !== "undefined" &&
        (localStorage.getItem("freya.displayName") || localStorage.getItem("freya.username"))) ||
      ""
    );
  } catch {
    return "";
  }
}

function readStoredRole() {
  try {
    return (typeof localStorage !== "undefined" && localStorage.getItem("freya.role")) || "";
  } catch {
    return "";
  }
}
const IconSearch = () => (
  <Svg>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16.5 16.5 4 4" />
  </Svg>
);
const IconStar = ({ filled = false }) => (
  <Svg filled={filled}>
    <path d="m12 3.2 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 15.6 7.2 18.1l.9-5.4-3.9-3.8 5.4-.8L12 3.2z" />
  </Svg>
);
/** Map pin — session pin (standard location pin, clearer than a thumbtack). */
const IconPin = () => (
  <Svg>
    <path d="M12 21s7-4.35 7-11a7 7 0 1 0-14 0c0 6.65 7 11 7 11z" />
    <circle cx="12" cy="10" r="2.5" />
  </Svg>
);
const IconDownload = () => (
  <Svg>
    <path d="M12 4v11M8 11l4 4 4-4" />
    <path d="M5 19h14" />
  </Svg>
);
const IconCopy = () => (
  <Svg>
    <rect x="8" y="8" width="12" height="12" />
    <path d="M4 16V4h12" />
  </Svg>
);
/** Install missing files — arrow into a tray, distinct from the file download. */
const IconInstall = () => (
  <Svg>
    <path d="M12 3v8" />
    <path d="m8 8 4 4 4-4" />
    <path d="M4 14.5h16V20H4z" />
  </Svg>
);
/** Animated download while a Civitai install job is in flight. */
const IconDownloadSpin = () => (
  <span className="icon-spin">
    <IconDownload />
  </span>
);
/** Red ! — dependency cannot be resolved (gone from Civitai). */
const IconMissing = () => (
  <span className="icon-missing" aria-hidden="true">
    !
  </span>
);
/** Open the image on Civitai. Color comes from the host, not this glyph. */
const IconExternal = () => (
  <Svg>
    <path d="M14 5h5v5" />
    <path d="M10 14 19 5" />
    <path d="M18 13v6H5V6h6" />
  </Svg>
);
const IconGallery = () => (
  <Svg>
    <rect x="3" y="3" width="7.5" height="7.5" />
    <rect x="13.5" y="3" width="7.5" height="7.5" />
    <rect x="3" y="13.5" width="7.5" height="7.5" />
    <rect x="13.5" y="13.5" width="7.5" height="7.5" />
  </Svg>
);
const IconClear = () => (
  <Svg>
    <path d="M5 7h14M9 7V5h6v2M8 7l1 12h6l1-12" />
  </Svg>
);
const IconRemix = () => (
  <Svg>
    <path d="M6 18H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2" />
    <path d="M14 4l4 4-8 8H6v-4l8-8z" />
  </Svg>
);
/** Civitai subnav: worded labels; Downloads stays right-aligned. */
const CIVITAI_SUBNAV = [
  { id: "search", label: "Search" },
  { id: "favorites", label: "Favorites" },
  { id: "installed", label: "Installed" },
  { id: "downloads", label: "Downloads", end: true },
];
const CIVITAI_AGENT_FOCUS = new Set(CIVITAI_SUBNAV.map((s) => s.id));

/** Favorites sub-tabs. Empty types stay hidden. Images are community gallery favorites. */
const FAVORITE_TYPE_TABS = [
  { id: "LORA", label: "LORA" },
  { id: "LoCon", label: "LoCon" },
  { id: "DoRA", label: "DoRA" },
  { id: "LyCORIS", label: "LyCORIS" },
  { id: "Checkpoint", label: "Checkpoint" },
  { id: "TextualInversion", label: "TextualInversion" },
  { id: "VAE", label: "VAE" },
  { id: "Images", label: "Images" },
];

/** Installed section order / labels by kind or modelType. */
const INSTALLED_SECTION_ORDER = [
  { id: "loras", title: "LoRAs", match: (t) => ["lora", "locon", "dora", "lycoris"].includes(t) },
  { id: "checkpoints", title: "Checkpoints", match: (t) => t === "checkpoint" },
  { id: "models", title: "Models", match: (t) => t === "model" },
  {
    id: "embeddings",
    title: "Embeddings",
    match: (t) => t === "textualinversion" || t === "embedding",
  },
  { id: "vae", title: "VAEs", match: (t) => t === "vae" },
];

function installedSectionId(asset) {
  const raw = String(asset?.modelType || asset?.kind || "").toLowerCase();
  // Prefer path prefix when kind/type is missing or generic.
  const path = String(asset?.path || "");
  if (path.startsWith("loras/")) return "loras";
  if (path.startsWith("checkpoints/")) return "checkpoints";
  if (path.startsWith("embeddings/")) return "embeddings";
  if (path.startsWith("vae/")) return "vae";
  for (const sec of INSTALLED_SECTION_ORDER) {
    if (sec.id === "models") continue; // only via explicit kind
    if (sec.match(raw)) return sec.id;
  }
  if (raw === "model") return "models";
  return "models";
}

function groupInstalledAssets(assets) {
  const buckets = new Map();
  for (const a of assets || []) {
    const id = installedSectionId(a);
    if (!buckets.has(id)) buckets.set(id, []);
    buckets.get(id).push(a);
  }
  const order = ["loras", "checkpoints", "models", "embeddings", "vae"];
  const titles = {
    loras: "LoRAs",
    checkpoints: "Checkpoints",
    models: "Models",
    embeddings: "Embeddings",
    vae: "VAEs",
  };
  const out = [];
  for (const id of order) {
    const items = buckets.get(id);
    if (items?.length) out.push({ id, title: titles[id], items });
  }
  for (const [id, items] of buckets) {
    if (!order.includes(id) && items.length) {
      out.push({ id, title: id.charAt(0).toUpperCase() + id.slice(1), items });
    }
  }
  return out;
}

function assetAuthor(item) {
  return String(
    item?.creator ||
      item?.username ||
      item?.user?.username ||
      item?.user ||
      item?.author ||
      "",
  ).trim();
}

/** Unique individual tag words (never joined phrases / trainedWords). */
function assetTags(item) {
  const raw = [];
  if (Array.isArray(item?.tags)) {
    for (const t of item.tags) {
      if (t && typeof t === "object" && t.name != null) raw.push(String(t.name));
      else if (t != null) raw.push(String(t));
    }
  } else if (typeof item?.tags === "string" && item.tags.trim()) {
    raw.push(item.tags);
  }
  const words = [];
  for (const s of raw) {
    for (const part of String(s).split(/[\s,;/|]+/)) {
      const w = part.trim();
      if (w) words.push(w);
    }
  }
  return uniqueSortedLabels(words);
}

/** Display / secondary sort name (LoRA or asset title). */
function assetModelLabel(item) {
  return String(item?.name || item?.modelName || item?.prompt || "").trim();
}

/** Filter + group-by "Model" = base model family (e.g. Illustrious XL), not LoRA name. */
function assetBaseModelLabel(item) {
  const checkpointName =
    typeof item?.checkpoint === "string"
      ? item.checkpoint
      : item?.checkpoint?.name || item?.checkpoint?.modelName || "";
  return String(item?.baseModel || checkpointName || "").trim();
}

function assetTypeLabel(item) {
  if (item?.kind === "community-image") {
    if (item.modelType) return item.modelType;
    const media = String(item.mediaType || item.type || "image")
      .trim()
      .toLowerCase();
    return media === "video" ? "Video" : "Image";
  }
  return favoriteTypeId(item) || item?.modelType || item?.kind || "Other";
}

function assetReviewCount(item) {
  const n = Number(item?.stats?.thumbsUpCount ?? item?.thumbsUp ?? item?.thumbsUpCount);
  return Number.isFinite(n) ? n : null;
}

function assetSearchHaystack(item) {
  const checkpointName =
    typeof item?.checkpoint === "string"
      ? item.checkpoint
      : item?.checkpoint?.name || item?.checkpoint?.modelName || "";
  return [
    item?.name,
    item?.baseModel,
    item?.modelType,
    item?.kind,
    item?.triggerWord,
    item?.path,
    assetAuthor(item),
    assetTags(item).join(" "),
    // Community image favorites
    item?.prompt,
    item?.negativePrompt,
    item?.negative,
    item?.modelName,
    checkpointName,
    item?.sampler,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/** Parse favoritedAt / installedAt / Civitai timestamps → ms (0 if unknown). */
function parseAssetTimeMs(raw) {
  if (raw == null || raw === "") return 0;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    // Worker emits unix seconds; ISO millis are much larger.
    if (n < 1e12) return Math.round(n * 1000);
    return Math.round(n);
  }
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function assetRecencyMs(item) {
  const versionCreated =
    item?.modelVersions?.find((v) => String(v?.id) === String(item?.versionId))?.createdAt ||
    item?.modelVersions?.[0]?.createdAt ||
    "";
  const candidates = [
    item?.favoritedAt,
    item?.installedAt,
    item?.updatedAt,
    item?.publishedAt,
    item?.createdAt,
    versionCreated,
  ];
  for (const raw of candidates) {
    const ms = parseAssetTimeMs(raw);
    if (ms > 0) return ms;
  }
  return 0;
}

function assetDownloadCount(item) {
  const n = Number(item?.stats?.downloadCount ?? item?.downloadCount);
  return Number.isFinite(n) ? n : null;
}

const LIBRARY_GROUP_OPTIONS = [
  { id: "none", label: "No grouping" },
  { id: "author", label: "Author" },
  { id: "model", label: "Model" },
  { id: "type", label: "Type" },
];

const LIBRARY_SORT_OPTIONS = [
  { id: "date", label: "Date" },
  { id: "author", label: "Author" },
  { id: "model", label: "Model" },
  { id: "type", label: "Type" },
  { id: "downloads", label: "Downloads" },
  { id: "reviews", label: "Reviews" },
];

function normalizeFilterList(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  const s = String(raw || "").trim();
  return s && s !== "all" ? [s] : [];
}

function filterSortLibraryItems(
  items,
  {
    query = "",
    types = [],
    authors = [],
    tags = [],
    models = [],
    /** @deprecated use authors */
    author = "",
    /** @deprecated use types */
    type = "all",
    sort = "date",
    mode = "favorites",
  } = {},
) {
  const q = String(query || "").trim().toLowerCase();
  const typeList = normalizeFilterList(types.length ? types : type);
  const authorList = normalizeFilterList(authors.length ? authors : author).map((s) =>
    s.toLowerCase(),
  );
  const tagList = normalizeFilterList(tags).map((s) => s.toLowerCase());
  const modelList = normalizeFilterList(models).map((s) => s.toLowerCase());
  let out = (items || []).slice();
  if (typeList.length) {
    out = out.filter((item) => {
      const label = assetTypeLabel(item);
      if (mode === "installed") {
        return typeList.some(
          (t) => installedSectionId(item) === t || label === t || item?.modelType === t,
        );
      }
      return typeList.some((t) => label === t || item?.modelType === t || favoriteTypeId(item) === t);
    });
  }
  if (authorList.length) {
    out = out.filter((item) => {
      const a = assetAuthor(item).toLowerCase();
      return a && authorList.some((want) => a === want);
    });
  }
  if (tagList.length) {
    out = out.filter((item) => {
      const have = assetTags(item).map((t) => t.toLowerCase());
      return tagList.some((want) => have.some((t) => t === want));
    });
  }
  if (modelList.length) {
    out = out.filter((item) => {
      const m = assetBaseModelLabel(item).toLowerCase();
      return m && modelList.some((want) => m === want);
    });
  }
  if (q) out = out.filter((item) => assetSearchHaystack(item).includes(q));
  const nameCmp = (a, b) =>
    assetModelLabel(a).localeCompare(assetModelLabel(b), undefined, { sensitivity: "base" });
  const baseCmp = (a, b) =>
    assetBaseModelLabel(a).localeCompare(assetBaseModelLabel(b), undefined, {
      sensitivity: "base",
    }) || nameCmp(a, b);
  const authorCmp = (a, b) =>
    assetAuthor(a).localeCompare(assetAuthor(b), undefined, { sensitivity: "base" }) || nameCmp(a, b);
  const typeCmp = (a, b) =>
    assetTypeLabel(a).localeCompare(assetTypeLabel(b), undefined, { sensitivity: "base" }) ||
    nameCmp(a, b);
  const numDesc = (da, db, fallback) => {
    const hasA = da != null;
    const hasB = db != null;
    if (hasA && hasB && da !== db) return db - da;
    if (hasA !== hasB) return hasA ? -1 : 1;
    return fallback();
  };
  const sortKey = sort === "name" || sort === "recent" ? (sort === "name" ? "model" : "date") : sort;
  if (sortKey === "model") {
    out.sort(baseCmp);
  } else if (sortKey === "author") {
    out.sort(authorCmp);
  } else if (sortKey === "type") {
    out.sort(typeCmp);
  } else if (sortKey === "downloads") {
    out.sort((a, b) => numDesc(assetDownloadCount(a), assetDownloadCount(b), () => nameCmp(a, b)));
  } else if (sortKey === "reviews") {
    out.sort((a, b) => numDesc(assetReviewCount(a), assetReviewCount(b), () => nameCmp(a, b)));
  } else {
    out.sort((a, b) => {
      const ta = assetRecencyMs(a);
      const tb = assetRecencyMs(b);
      if (ta !== tb) return tb - ta;
      return 0;
    });
  }
  return out;
}

function libraryGroupKey(item, groupBy) {
  if (groupBy === "author") {
    return assetAuthor(item) || "Unknown author";
  }
  if (groupBy === "model" || groupBy === "base") {
    return assetBaseModelLabel(item) || "Unknown base";
  }
  if (groupBy === "type") {
    return assetTypeLabel(item);
  }
  return "all";
}

function groupLibraryItems(items, groupBy = "none") {
  if (!groupBy || groupBy === "none") {
    return [{ id: "all", title: null, items: items || [] }];
  }
  const buckets = new Map();
  for (const item of items || []) {
    const key = libraryGroupKey(item, groupBy);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .map(([title, groupItems]) => ({ id: title, title, items: groupItems }));
}

function uniqueSortedLabels(values) {
  return [
    ...new Set(
      (values || [])
        .map((s) => String(s || "").trim())
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

function libraryOptionLists(items, query = "") {
  const q = String(query || "").trim().toLowerCase();
  // Free-text narrows the item pool first; dropdowns then list authors/tags/types/models
  // from that pool (so API queries like "portrait lora" still yield useful options).
  const pool = q
    ? (items || []).filter((item) => assetSearchHaystack(item).includes(q))
    : items || [];
  const authors = [];
  const tags = [];
  const types = [];
  const models = [];
  for (const item of pool) {
    const a = assetAuthor(item);
    if (a) authors.push(a);
    types.push(assetTypeLabel(item));
    const m = assetBaseModelLabel(item);
    if (m) models.push(m);
    for (const t of assetTags(item)) tags.push(t);
  }
  return {
    authors: uniqueSortedLabels(authors),
    tags: uniqueSortedLabels(tags),
    types: uniqueSortedLabels(types),
    models: uniqueSortedLabels(models),
  };
}

/** True when Favorites/Installed need a Civitai hydrate for filter/sort/group fields. */
function libraryMetaIncomplete(item) {
  if (!item || item.kind === "community-image") return false;
  const hasAuthor = Boolean(assetAuthor(item));
  const hasBase = Boolean(String(item.baseModel || "").trim());
  const hasType = Boolean(String(item.modelType || item.kind || "").trim());
  const hasStats = Boolean(assetStatsBlob(item));
  // Tags are nice-to-have (some Civitai assets have none); still fill when present.
  return !hasAuthor || !hasBase || !hasType || !hasStats;
}

/** Normalize community gallery rows so LibraryFilterBar can filter/sort/group them. */
function communityLibraryItem(item) {
  if (!item) return item;
  const resources = Array.isArray(item.resources) ? item.resources : [];
  const tagBits = [];
  for (const r of resources) {
    if (r?.name) tagBits.push(String(r.name));
    if (r?.type) tagBits.push(String(r.type));
  }
  const media = String(item.mediaType || item.type || "image")
    .trim()
    .toLowerCase();
  const modelType = media === "video" ? "Video" : "Image";
  return {
    ...item,
    kind: "community-image",
    name: item.prompt || item.name || `Image ${item.id}`,
    creator: item.username || item.creator || assetAuthor(item) || "",
    username: item.username || item.creator || "",
    baseModel: item.checkpoint || item.baseModel || "",
    modelType,
    tags: item.tags?.length ? item.tags : tagBits,
    publishedAt: item.publishedAt || item.createdAt || null,
  };
}

/** Shared Search / Favorites / Installed control bar. */
function LibraryFilterBar({
  query,
  onQueryChange,
  queryPlaceholder = "Search…",
  onQuerySubmit,
  authors,
  tags,
  types,
  models,
  selectedAuthors,
  selectedTags,
  selectedTypes,
  selectedModels,
  onAuthorsChange,
  onTagsChange,
  onTypesChange,
  onModelsChange,
  sort,
  onSortChange,
  groupBy,
  onGroupByChange,
  trailing = null,
}) {
  return (
    <div className="row library-toolbar library-filter-bar">
      <input
        style={{ flex: 1, minWidth: "10rem" }}
        type="search"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onQuerySubmit) {
            e.preventDefault();
            onQuerySubmit();
          }
        }}
        placeholder={queryPlaceholder}
        aria-label={queryPlaceholder}
      />
      <MultiSelectDropdown
        label="Author"
        ariaLabel="Filter by author"
        options={authors}
        selected={selectedAuthors}
        onChange={onAuthorsChange}
      />
      <MultiSelectDropdown
        label="Tag"
        ariaLabel="Filter by tag"
        options={tags}
        selected={selectedTags}
        onChange={onTagsChange}
      />
      <MultiSelectDropdown
        label="Type"
        ariaLabel="Filter by type"
        options={types}
        selected={selectedTypes}
        onChange={onTypesChange}
      />
      <MultiSelectDropdown
        label="Model"
        ariaLabel="Filter by base model"
        options={models}
        selected={selectedModels}
        onChange={onModelsChange}
      />
      <select
        className="library-filter-select"
        aria-label="Sort by"
        value={sort}
        onChange={(e) => onSortChange(e.target.value)}
      >
        {LIBRARY_SORT_OPTIONS.map((opt) => (
          <option key={opt.id} value={opt.id}>
            Sort: {opt.label}
          </option>
        ))}
      </select>
      <select
        className="library-filter-select"
        aria-label="Group by"
        value={groupBy}
        onChange={(e) => onGroupByChange(e.target.value)}
      >
        {LIBRARY_GROUP_OPTIONS.map((opt) => (
          <option key={opt.id} value={opt.id}>
            Group: {opt.label}
          </option>
        ))}
      </select>
      {trailing}
    </div>
  );
}

function MultiSelectDropdown({ label, options, selected, onChange, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const selectedSet = new Set(selected || []);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  const count = selectedSet.size;
  return (
    <div className="library-ms" ref={rootRef}>
      <button
        type="button"
        className={`ghost library-ms-trigger${count ? " is-on" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel || label}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
        {count ? ` (${count})` : ""}
      </button>
      {open ? (
        <div className="library-ms-menu" role="listbox" aria-multiselectable="true">
          {!options.length ? (
            <p className="hint library-ms-empty">No options</p>
          ) : (
            options.map((opt) => {
              const on = selectedSet.has(opt);
              return (
                <label key={opt} className="library-ms-option">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => {
                      const next = on
                        ? (selected || []).filter((s) => s !== opt)
                        : [...(selected || []), opt];
                      onChange(next);
                    }}
                  />
                  <span>{opt}</span>
                </label>
              );
            })
          )}
          {count ? (
            <button
              type="button"
              className="ghost library-ms-clear"
              onClick={() => onChange([])}
            >
              Clear
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const CIVITAI_THUMB_CACHE_KEY = "freya.civitaiThumbCache";

function readThumbCache() {
  try {
    const raw = localStorage.getItem(CIVITAI_THUMB_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeThumbCache(map) {
  try {
    localStorage.setItem(CIVITAI_THUMB_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function thumbCacheKey(item) {
  const mid = item?.modelId ?? item?.civitaiModelId;
  if (mid != null && mid !== "") return `m:${mid}`;
  if (item?.versionId != null && item.versionId !== "") return `v:${item.versionId}`;
  return null;
}

function rememberCivitaiThumb(item, url) {
  if (!url) return;
  const key = thumbCacheKey(item);
  if (!key) return;
  const map = readThumbCache();
  if (map[key] === url) return;
  map[key] = url;
  const keys = Object.keys(map);
  if (keys.length > 400) {
    for (const k of keys.slice(0, keys.length - 300)) delete map[k];
  }
  writeThumbCache(map);
}

function cachedCivitaiThumb(item) {
  const key = thumbCacheKey(item);
  if (!key) return null;
  return readThumbCache()[key] || null;
}

/** Prefer real image URLs — meta, imageUrls, localStorage cache, then favorites. */
function pickCivitaiStill(urls) {
  const list = (urls || []).filter(Boolean);
  return list.find((u) => !urlLooksLikeVideo(u)) || list[0] || null;
}

function pickCivitaiThumb(item, favoritesList = []) {
  if (!item) return null;
  const direct =
    pickCivitaiStill([item.thumbnailUrl, ...(item.imageUrls || [])]) ||
    item.thumbnailUrl ||
    item.imageUrls?.[0] ||
    null;
  if (direct) return direct;
  const cached = cachedCivitaiThumb(item);
  if (cached) return cached;
  const mid = resolveCivitaiModelId(item);
  const vid = item.versionId;
  const fromFav = (favoritesList || []).find(
    (f) =>
      (mid != null && resolveCivitaiModelId(f) === mid) ||
      (vid != null && String(f.versionId) === String(vid)),
  );
  return (
    pickCivitaiStill([fromFav?.thumbnailUrl, ...(fromFav?.imageUrls || [])]) ||
    fromFav?.thumbnailUrl ||
    fromFav?.imageUrls?.[0] ||
    null
  );
}

/** Keep in sync with order_lookup_assets in crates/freya-api/src/routes.rs. */
function assetLabelKey(raw) {
  const file = String(raw || "").split(/[/\\]/).pop() || "";
  const stem = file.replace(/\.(safetensors|ckpt|pt|gguf|bin)$/i, "");
  return stem.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function queryHitsLabel(query, label) {
  const q = assetLabelKey(query);
  const n = assetLabelKey(label);
  if (q.length < 3 || !n) return false;
  if (q === n) return true;
  return (q.length >= 4 && n.includes(q)) || (n.length >= 4 && q.includes(n));
}

function cardVersionId(item) {
  const n = Number(item?.versionId);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Same installed file: equal version ids, or equal name/stem when a version is missing.
 * Different version ids stay distinct so the other version remains a new hit.
 */
function lookupSameAsset(local, search) {
  if (!local || !search) return false;
  const lv = cardVersionId(local);
  const sv = cardVersionId(search);
  if (lv && sv) return lv === sv;
  const localKeys = [
    assetLabelKey(local.name),
    assetLabelKey(local.path),
    assetLabelKey(local.fileName),
  ].filter(Boolean);
  const searchKeys = [assetLabelKey(search.name), assetLabelKey(search.fileName)].filter(Boolean);
  return localKeys.some((lk) => searchKeys.includes(lk));
}

/** Query text that is a Civitai version id (the whole query, or a 4+ digit token). */
function queryHitsVersion(query, item) {
  const vid = cardVersionId(item);
  if (!vid || !query) return false;
  const q = String(query).trim();
  if (q === String(vid)) return true;
  return q.split(/[^0-9]+/).some((tok) => tok.length >= 4 && Number(tok) === vid);
}

/** Search hit from this chat lookup. A worker-library row is not a search hit unless stamped. */
function isLookupSearchCard(card) {
  if (!card) return false;
  if (card.fromChatSearch) return true;
  if (card.path) return false;
  return (
    resolveCivitaiModelId(card) != null ||
    cardVersionId(card) != null ||
    Boolean(card.downloadUrl || card.civitaiUrl || card.thumbnailUrl || card.imageUrls?.length)
  );
}

/** Installed file matches the chat lookup by name, filename, version id, or a search hit. */
function installedMatchesLookup(local, query, searchHits) {
  if (!local) return false;
  const q = String(query || "").trim();
  if (q) {
    if (queryHitsLabel(q, local.name)) return true;
    if (queryHitsLabel(q, local.path)) return true;
    if (queryHitsLabel(q, local.fileName)) return true;
    if (queryHitsVersion(q, local)) return true;
  }
  return (searchHits || []).some(
    (c) =>
      lookupSameAsset(local, c) ||
      Boolean(local.path && c?.path && local.path === c.path),
  );
}

function findInstalledMatch(item, installed) {
  if (!item || !installed?.length) return null;
  if (item.path) {
    const byPath = installed.find((a) => a?.path && a.path === item.path);
    if (byPath) return byPath;
  }
  return installed.find((a) => lookupSameAsset(a, item)) || null;
}

function mergeInstalledCard(card, live) {
  const searchModel = !card?.path ? resolveCivitaiModelId(card) : null;
  const modelId = live?.modelId ?? card?.modelId ?? searchModel ?? null;
  return {
    ...(card || {}),
    ...(live || {}),
    modelId: modelId || null,
    versionId: live?.versionId ?? card?.versionId ?? null,
    thumbnailUrl: live?.thumbnailUrl || card?.thumbnailUrl || null,
    imageUrls: live?.imageUrls?.length ? live.imageUrls : card?.imageUrls,
    path: live?.path || card?.path || null,
    name: live?.name || card?.name,
    modelType: live?.modelType || live?.kind || card?.modelType,
    baseModel: live?.baseModel || card?.baseModel,
    triggerWord: live?.triggerWord || card?.triggerWord,
    civitaiUrl: live?.civitaiUrl || card?.civitaiUrl,
    downloadUrl: live?.downloadUrl || card?.downloadUrl,
    fromChatSearch: Boolean(card?.fromChatSearch || live?.fromChatSearch),
    installed: true,
  };
}

function lookupCardKey(item) {
  if (item?.path) return `p:${item.path}`;
  const ver = cardVersionId(item);
  if (ver) return `v:${ver}`;
  return `n:${assetLabelKey(item?.name)}:${item?.id ?? ""}`;
}

/**
 * Installed rows: only worker files that match this chat lookup
 * (name, filename, or version id — or the same asset as a search hit).
 * Other search hits stay in `fresh`. A full library dump is not listed.
 */
function presentLookup(cards, installed, query) {
  const existing = [];
  const fresh = [];
  const seen = new Set();
  const pushExisting = (item) => {
    const key = lookupCardKey(item);
    if (!key || seen.has(key)) return;
    seen.add(key);
    existing.push(item);
  };
  const list = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const searchHits = list.filter(isLookupSearchCard);
  const q = String(query || "").trim();
  const candidates = [];
  const seenPath = new Set();
  const pushCandidate = (asset) => {
    if (!asset) return;
    if (asset.path) {
      if (seenPath.has(asset.path)) return;
      seenPath.add(asset.path);
    }
    candidates.push(asset);
  };
  for (const local of installed || []) pushCandidate(local);
  for (const card of list) {
    if (card.path) pushCandidate(card);
  }
  for (const local of candidates) {
    const searchedFile = Boolean(local.fromChatSearch && local.path);
    if (!searchedFile && !installedMatchesLookup(local, q, searchHits)) continue;
    if (
      existing.some(
        (e) => lookupSameAsset(e, local) || (local.path && e.path === local.path),
      )
    ) {
      continue;
    }
    const hit = searchHits.find((c) => c !== local && lookupSameAsset(local, c));
    pushExisting(mergeInstalledCard(hit || local, local));
  }
  for (const card of searchHits) {
    if (card.path && existing.some((e) => e.path === card.path)) continue;
    if (existing.some((e) => lookupSameAsset(e, card))) continue;
    const key = lookupCardKey(card);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    fresh.push({ ...card, installed: false });
  }
  return { existing, fresh };
}

function isCheckpointAsset(item) {
  if (!item) return false;
  const path = String(item.path || "");
  if (path.startsWith("checkpoints/")) return true;
  const t = String(item.modelType || item.kind || item.type || "")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  return t === "checkpoint" || t === "model" || t === "ckpt";
}

function communityInstallableMissing(item, installedAssets) {
  return (item?.missingResources || []).filter((r) => {
    if (!r || r.installable === false || !(r.modelVersionId || r.modelId)) return false;
    // Drop deps that landed on the worker since the gallery page was fetched.
    if (Array.isArray(installedAssets) && findInstalledResource(r, installedAssets)) {
      return false;
    }
    return true;
  });
}

/** Stable key for a Civitai model/version that 404'd. Prefer version id. */
function civitaiGoneKey(item) {
  if (!item) return "";
  const vid = positiveId(item.versionId ?? item.modelVersionId);
  if (vid) return `v:${vid}`;
  const mid = positiveId(item.modelId ?? item.id);
  if (mid) return `m:${mid}`;
  return "";
}

function readCivitaiGoneMap() {
  try {
    const raw = sessionStorage.getItem(CIVITAI_GONE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeCivitaiGoneMap(map) {
  try {
    sessionStorage.setItem(CIVITAI_GONE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* quota / private mode */
  }
}

function cardFromCommunityResource(resource) {
  if (!resource) return null;
  return {
    name: resource.name || `version ${resource.modelVersionId || resource.modelId}`,
    modelType: communityInstallType(resource.type),
    versionId: resource.modelVersionId || undefined,
    modelId: resource.modelId || undefined,
    destPath: resource.destPath || undefined,
  };
}

function communityInstallType(raw) {
  const t = String(raw || "")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  if (t === "checkpoint" || t === "model" || t === "ckpt") return "Checkpoint";
  if (t === "textualinversion" || t === "embedding" || t === "embed") return "TextualInversion";
  if (t === "locon") return "LoCon";
  if (t === "dora") return "DoRA";
  if (t === "lycoris" || t === "lyco") return "LyCORIS";
  return "LORA";
}

function familyKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function checkpointMatchesFamily(asset, family) {
  const want = familyKey(family);
  if (!want || want.length < 3) return false;
  const base = familyKey(asset?.baseModel);
  const name = familyKey(`${asset?.name || ""} ${asset?.path || ""}`);
  if (base && (base === want || base.includes(want) || want.includes(base))) return true;
  return name.includes(want);
}

/** Model-card favorite bucket. Community images are a separate list, never folded into LORA. */
function favoriteTypeId(item) {
  if (item?.kind === "community-image") return "";
  const path = String(item?.path || "");
  const t = String(item?.modelType || item?.kind || item?.type || "")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  if (t === "locon") return "LoCon";
  if (t === "dora") return "DoRA";
  if (t === "lycoris" || t === "lyco") return "LyCORIS";
  if (
    t === "textualinversion" ||
    t === "embedding" ||
    t === "embed" ||
    path.startsWith("embeddings/")
  ) {
    return "TextualInversion";
  }
  if (t === "vae" || path.startsWith("vae/")) return "VAE";
  if (t === "checkpoint" || t === "ckpt" || t === "model" || path.startsWith("checkpoints/")) {
    return "Checkpoint";
  }
  return "LORA";
}

function positiveId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function hashToken(raw) {
  const trimmed = String(raw || "")
    .trim()
    .replace(/^['"]|['"]$/g, "");
  const hex = (trimmed.split(/[:/]/).pop() || "").trim();
  if (hex.length < 10 || hex.length > 128 || !/^[0-9a-f]+$/i.test(hex)) return "";
  return hex.toLowerCase();
}

function hashesMatch(a, b) {
  const left = hashToken(a);
  const right = hashToken(b);
  if (!left || !right) return false;
  return left === right || left.startsWith(right) || right.startsWith(left);
}

function kindBucket(raw) {
  const t = String(raw || "")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  if (["checkpoint", "model", "ckpt", "base"].includes(t)) return "checkpoint";
  if (["textualinversion", "embedding", "embed", "textinversion"].includes(t)) return "embedding";
  if (
    t === "lora" ||
    t === "locon" ||
    t === "dora" ||
    t === "lycoris" ||
    t === "lyco" ||
    t.includes("lora")
  ) {
    return "lora";
  }
  return "other";
}

function kindsCompatible(resourceType, assetKind) {
  const resource = kindBucket(resourceType);
  const asset = kindBucket(assetKind);
  return resource === asset || asset === "other" || resource === "other";
}

/** Filename, stem, or display name against an installed row (same spirit as chat lookup). */
function labelMatchesAsset(label, asset) {
  const want = String(label || "").trim();
  if (!want || !asset) return false;
  for (const field of [asset.name, asset.path, asset.fileName, asset.id]) {
    if (field && queryHitsLabel(want, field)) return true;
  }
  return false;
}

function sameCheckpointPath(a, b) {
  const left = String(a || "").trim();
  const right = String(b || "").trim();
  if (!left || !right) return false;
  if (left === right) return true;
  const lk = assetLabelKey(left);
  const rk = assetLabelKey(right);
  return Boolean(lk && rk && lk === rk);
}

/** Same rules as the API resource match: version id wins, then model id, hash, then file stem. */
function resourceMatchesAsset(resource, asset) {
  if (!resource || !asset) return false;
  const rv = positiveId(resource.modelVersionId ?? resource.versionId);
  const av = positiveId(asset.versionId);
  if (rv && av) return rv === av;
  const rm = positiveId(resource.modelId);
  const am = positiveId(asset.modelId);
  if (rm && am && rm !== am) return false;
  if (rm && am && !rv) {
    return kindsCompatible(resource.type || resource.modelType, asset.modelType || asset.kind);
  }
  if (resource.hash && asset.hash && hashesMatch(resource.hash, asset.hash)) return true;
  const resourceType = resource.type || resource.modelType || "Checkpoint";
  if (!kindsCompatible(resourceType, asset.modelType || asset.kind)) return false;
  const name = String(resource.name || "").trim();
  if (!name) return false;
  return labelMatchesAsset(name, asset);
}

function slimCommunityResource(resource) {
  if (!resource) return null;
  const name = String(resource.name || "").trim();
  const type = resource.type || resource.modelType || "";
  const modelVersionId = positiveId(resource.modelVersionId ?? resource.versionId);
  const modelId = positiveId(resource.modelId);
  if (!name && !modelVersionId && !modelId && !resource.hash) return null;
  return {
    name,
    type,
    modelVersionId,
    modelId,
    hash: resource.hash || null,
    weight: resource.weight ?? null,
    installable: resource.installable !== false,
    destPath: resource.destPath || null,
  };
}

function checkpointResourceOf(item) {
  const resources = Array.isArray(item?.resources) ? item.resources : [];
  const found = resources.filter((r) =>
    isCheckpointAsset({
      modelType: r?.type || r?.modelType,
      type: r?.type || r?.modelType,
    }),
  );
  const named = found.find((r) => String(r?.name || "").trim()) || found[0];
  if (named) return named;
  const name = String(item?.checkpoint || "").trim();
  if (!name) return null;
  return { name, type: "Checkpoint" };
}

function findInstalledResource(resource, assets) {
  if (!resource) return null;
  return (assets || []).find((asset) => resourceMatchesAsset(resource, asset)) || null;
}

function recommendedCheckpointsFromCard(card, versionId) {
  if (!card) return [];
  const versions = card.modelVersions || [];
  const ver =
    versions.find((v) => versionId != null && String(v.id) === String(versionId)) ||
    versions[0] ||
    null;
  const raw =
    (ver?.recommendedResources?.length ? ver.recommendedResources : card.recommendedResources) ||
    [];
  return raw
    .map(recommendedResourceCard)
    .filter((rec) => rec && isCheckpointAsset(rec))
    .map((rec) => ({
      id: rec.id,
      modelId: rec.modelId ?? rec.id,
      name: rec.name,
      modelType: "Checkpoint",
      versionId: rec.versionId ?? null,
      baseModel: rec.baseModel || null,
    }));
}

function findContextCard(ctx, pools) {
  if (!ctx) return null;
  const list = (pools || []).filter(Boolean);
  const id = ctx.modelId != null && ctx.modelId !== "" ? String(ctx.modelId) : "";
  const ver =
    ctx.modelVersionId != null && ctx.modelVersionId !== "" ? String(ctx.modelVersionId) : "";
  if (id) {
    const hit = list.find((card) => {
      const cid = resolveCivitaiModelId(card);
      return cid != null && String(cid) === id;
    });
    if (hit) return hit;
  }
  if (ver) {
    const hit = list.find((card) => card.versionId != null && String(card.versionId) === ver);
    if (hit) return hit;
  }
  const name = assetLabelKey(ctx.name || "");
  if (name.length >= 4) return list.find((card) => assetLabelKey(card.name) === name) || null;
  return null;
}

function originFromCard(card, ctx) {
  if (!card && !ctx) return null;
  const versionId = ctx?.modelVersionId || card?.versionId || null;
  const versions = card?.modelVersions || [];
  const ver =
    versions.find((v) => versionId != null && String(v.id) === String(versionId)) ||
    versions[0] ||
    null;
  return {
    modelId: (card ? resolveCivitaiModelId(card) : null) ?? ctx?.modelId ?? null,
    modelVersionId: versionId,
    name: card?.name || ctx?.name || null,
    modelType: card?.modelType || card?.kind || null,
    baseModel: ver?.baseModel || card?.baseModel || null,
    path: card?.path || null,
    versionId: card?.versionId ?? versionId,
    hash: card?.hash || null,
    recommended: recommendedCheckpointsFromCard(card, versionId),
  };
}

function mergeOrigin(primary, extra) {
  if (!primary) return extra || null;
  if (!extra) return primary;
  return {
    modelId: primary.modelId || extra.modelId || null,
    modelVersionId: primary.modelVersionId || extra.modelVersionId || null,
    name: primary.name || extra.name || null,
    modelType: primary.modelType || extra.modelType || null,
    baseModel: primary.baseModel || extra.baseModel || null,
    path: primary.path || extra.path || null,
    versionId: primary.versionId || extra.versionId || null,
    hash: primary.hash || extra.hash || null,
    recommended: primary.recommended?.length ? primary.recommended : extra.recommended || [],
  };
}

/**
 * Installed checkpoint for a community image.
 * The post's own checkpoint wins when that file is on the worker.
 * Otherwise the original asset's recommended checkpoint, when that file is installed.
 * Does not pick a same-family substitute and does not download.
 */
function installedBaseForCommunityImage(item, installed, origin) {
  const checkpoints = (installed || []).filter(isCheckpointAsset);
  const fromPost = findInstalledResource(checkpointResourceOf(item), checkpoints);
  if (fromPost) return fromPost;
  const ckLabel = String(item?.checkpoint || "").trim();
  if (ckLabel) {
    const byLabel = checkpoints.find((asset) => labelMatchesAsset(ckLabel, asset));
    if (byLabel) return byLabel;
  }
  const fb = origin || item?.fallbackCheckpoint || null;
  if (!fb) return null;
  if (isCheckpointAsset({ modelType: fb.modelType, kind: fb.modelType, path: fb.path })) {
    const self = findInstalledResource(
      {
        name: fb.name,
        type: "Checkpoint",
        modelVersionId: fb.modelVersionId || fb.versionId,
        modelId: fb.modelId,
        hash: fb.hash,
      },
      checkpoints,
    );
    if (self) return self;
    if (fb.name) {
      const byName = checkpoints.find((asset) => labelMatchesAsset(fb.name, asset));
      if (byName) return byName;
    }
    if (fb.path) {
      const byPath = checkpoints.find((asset) => sameCheckpointPath(asset.path, fb.path));
      if (byPath) return byPath;
    }
  }
  for (const rec of fb.recommended || []) {
    if (!isCheckpointAsset({ modelType: rec.modelType || rec.type, type: rec.type })) continue;
    const hit =
      findInstalledResource(
        {
          name: rec.name,
          type: "Checkpoint",
          modelVersionId: rec.versionId || rec.modelVersionId,
          modelId: rec.modelId || rec.id,
          hash: rec.hash,
        },
        checkpoints,
      ) ||
      (rec.name ? checkpoints.find((asset) => labelMatchesAsset(rec.name, asset)) : null);
    if (hit) return hit;
  }
  return null;
}

function resourceLooksLikeLora(resource) {
  return kindBucket(resource?.type || resource?.modelType) === "lora";
}

function loraScaleDefault(item, extra = {}, resourceWeight) {
  const candidates = [
    extra.scale,
    item?.scale,
    item?.weight,
    item?.strength,
    resourceWeight,
  ];
  for (const c of candidates) {
    if (c != null && c !== "" && !Number.isNaN(Number(c))) return Number(c);
  }
  return 1.0;
}

/** Installed LoRAs named on a community post — does not download missing files. */
function installedLorasFromPostResources(item, installed) {
  const pinnable = (installed || []).filter(isPinnableAsset);
  const resources = Array.isArray(item?.resources) ? item.resources : [];
  const out = [];
  const seen = new Set();
  for (const resource of resources) {
    if (!resourceLooksLikeLora(resource)) continue;
    const hit = findInstalledResource(resource, pinnable);
    if (!hit) continue;
    const key = loraKey(hit);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

/** Every installed LoRA on the post, plus gallery-context LoRA when it is not already listed. */
function installedLorasToPinFromCommunity(item, installed, galleryContext) {
  const fromPost = installedLorasFromPostResources(item, installed);
  const ctx = installedGalleryContextLora(galleryContext, installed);
  if (!ctx) return fromPost;
  const seen = new Set(fromPost.map((l) => loraKey(l)));
  if (seen.has(loraKey(ctx))) return fromPost;
  return [...fromPost, ctx];
}

function postResourceForLora(lora, postResources) {
  return (
    (postResources || []).find(
      (r) => resourceLooksLikeLora(r) && findInstalledResource(r, [lora]),
    ) || null
  );
}

/** Append trigger tokens for pinned LoRAs when they are not already in the prompt. */
function appendMissingLoraTriggers(prompt, loras) {
  let next = String(prompt || "").trim();
  const lower = next.toLowerCase();
  const add = [];
  for (const lora of loras || []) {
    const tw = String(lora?.triggerWord || "").trim();
    if (!tw || lower.includes(tw.toLowerCase())) continue;
    add.push(tw);
  }
  if (!add.length) return next;
  return `${next}, ${add.join(", ")}`;
}

/** Gallery opened for a model — pin that LoRA when it is already on the worker. */
function installedGalleryContextLora(ctx, installed) {
  if (!ctx) return null;
  const pinnable = (installed || []).filter(isPinnableAsset);
  const hit = findInstalledResource(
    {
      name: ctx.name || "",
      type: "LORA",
      modelVersionId: ctx.modelVersionId ?? null,
      modelId: ctx.modelId ?? null,
    },
    pinnable,
  );
  return hit && isPinnableAsset(hit) ? hit : null;
}

function communityCheckpointLine(item) {
  if (!item?.checkpoint) return "";
  // Image favorites omit install flags; live gallery rows keep installed/different.
  const hasInstallStatus =
    typeof item.checkpointInstalled === "boolean" ||
    typeof item.checkpointDifferent === "boolean";
  if (!hasInstallStatus) return String(item.checkpoint);
  return [
    item.checkpoint,
    item.checkpointDifferent ? "different" : "",
    item.checkpointInstalled ? "installed" : "not installed",
  ]
    .filter(Boolean)
    .join(" · ");
}

function normalizeImageFavorite(item) {
  if (!item || item.id == null) return null;
  const meta = item.meta && typeof item.meta === "object" ? item.meta : {};
  const negative = String(item.negativePrompt || item.negative || "");
  return {
    kind: "community-image",
    id: item.id,
    url: item.url || item.thumbnailUrl || "",
    thumbnailUrl: item.thumbnailUrl || item.url || "",
    mediaType: item.mediaType || item.type || null,
    prompt: String(item.prompt || ""),
    negativePrompt: negative,
    negative,
    sampler: item.sampler ?? meta.sampler ?? null,
    steps: item.steps ?? meta.steps ?? null,
    cfg: item.cfg ?? meta.cfg ?? null,
    seed: item.seed ?? meta.seed ?? null,
    clipSkip: item.clipSkip ?? meta.clipSkip ?? null,
    size: item.size || meta.size || null,
    meta,
    nsfw: Boolean(item.nsfw),
    civitaiUrl: item.civitaiUrl || null,
    checkpoint: item.checkpoint || null,
    resources: Array.isArray(item.resources) ? item.resources : [],
    missingResources: Array.isArray(item.missingResources) ? item.missingResources : [],
    modelId: item.modelId ?? null,
    modelVersionId: item.modelVersionId ?? null,
    modelName: item.modelName || null,
    fallbackCheckpoint: item.fallbackCheckpoint || null,
  };
}

function priorToolContext(session) {
  const lines = [];
  const pins = (session?.pinnedLoras || []).map((l) => l?.name).filter(Boolean);
  if (pins.length) lines.push(`pinned: ${pins.join(", ")}`);
  for (const message of session?.messages || []) {
    for (const action of message.actions || []) {
      if (action?.status !== "executed") continue;
      if (action.type === "install_asset") {
        const name = action.args?.name || action.result?.destPath;
        if (name) lines.push(`installed: ${name}`);
      }
      if (action.type === "set_base_model") {
        const model = action.result?.model || action.args?.model;
        if (model) lines.push(`base: ${model}`);
      }
      if (action.type === "pin_lora" && Array.isArray(action.result?.pinnedLoras)) {
        const names = action.result.pinnedLoras.map((l) => l?.name).filter(Boolean);
        if (names.length) lines.push(`pinned: ${names.join(", ")}`);
      }
      if (action.type === "search_civitai") {
        const type = action.result?.type || action.args?.type || "";
        const query = action.result?.query || action.args?.query || "";
        if (query) lines.push(`searched ${type}: ${query}`.trim());
      }
    }
  }
  return [...new Set(lines)].slice(-16).join("\n");
}

function replyMentionsName(content, name) {
  const label = String(name || "").trim();
  if (label.length < 2) return false;
  return String(content || "").toLowerCase().includes(label.toLowerCase());
}

function referencedAssets(message) {
  const out = [];
  const seen = new Set();
  const push = (item) => {
    const name = String(item?.name || "").trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...item, name });
  };
  for (const item of message?.loras || []) {
    if (replyMentionsName(message?.content, item?.name)) push(item);
  }
  for (const action of message?.actions || []) {
    if (action?.status !== "executed" && action?.status !== "proposed") continue;
    if (action.type !== "install_asset" && action.type !== "pin_lora" && action.type !== "set_base_model") {
      continue;
    }
    const raw = action.args?.name || action.result?.name || action.result?.model || action.args?.model;
    if (!raw) continue;
    const name = String(raw).split("/").pop().replace(/\.safetensors$/i, "");
    if (replyMentionsName(message?.content, name) || action.type !== "search_civitai") push({ name, path: action.result?.model || action.args?.model || action.args?.path || action.args?.destPath });
  }
  return out.slice(0, 4);
}

function imageLinkLabel(art, index) {
  const prompt = String(art?.prompt || "").trim();
  if (!prompt) return index === 0 ? "Image" : `Image ${index + 1}`;
  return prompt.length > 42 ? `${prompt.slice(0, 42)}…` : prompt;
}

/** Prefer the search payload (already installed-first). Otherwise list installed/local. */
function cardsFromChatPayload(data) {
  const actions = Array.isArray(data?.actions) ? data.actions : [];
  const searches = actions.filter(
    (a) => a?.type === "search_civitai" && a.status === "executed" && Array.isArray(a.result?.loras),
  );
  if (searches.length) {
    return searches.flatMap((a) =>
      a.result.loras.filter(Boolean).map((c) => ({ ...c, fromChatSearch: true })),
    );
  }
  const listed = [];
  for (const a of actions) {
    if (a?.status !== "executed" || !a.result) continue;
    if (a.type === "list_loras" && Array.isArray(a.result.loras)) listed.push(...a.result.loras);
    if (a.type === "list_checkpoints" && Array.isArray(a.result.checkpoints)) {
      listed.push(...a.result.checkpoints);
    }
    if (a.type === "list_installed") {
      for (const key of ["loras", "checkpoints", "embeddings", "vaes"]) {
        if (Array.isArray(a.result[key])) listed.push(...a.result[key]);
      }
    }
  }
  if (listed.length) return listed;
  return Array.isArray(data?.loras) ? data.loras : [];
}

/** Dismiss helpers shared by compact + grouped chrome menus. */
function useChromeMenuDismiss(open, onOpen, ref) {
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") onOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onOpen, ref]);
}

/**
 * $ icon → popover list (same chrome as the model menus).
 * One pick sets the cost tier and closes.
 */
function CostTierMenu({ value, onChange, open, onOpen }) {
  const ref = useRef(null);
  useChromeMenuDismiss(open, onOpen, ref);
  const current = costTierCurrent(value);

  return (
    <div className="chrome-menu chrome-menu-align-end composer-cost-menu" ref={ref}>
      <button
        type="button"
        className={`ghost icon-btn${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Cost: ${current.label}`}
        title={`Cost: ${current.label}`}
        onClick={() => onOpen(!open)}
      >
        <span className="cost-tier-mark" aria-hidden="true">$</span>
        <span className="sr-only">Cost: {current.label}</span>
      </button>
      {open && (
        <div className="chrome-popover" role="dialog" aria-label={`Cost: ${current.label}`}>
          <div className="cost-tier-menu-current">
            <span>Cost</span>
            <span>{current.label}</span>
          </div>
          <ul className="chrome-popover-list" role="listbox" aria-label="Cost tier">
            {COST_TIERS.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={t.id === current.id}
                  className={t.id === current.id ? "active" : ""}
                  onClick={() => {
                    onChange(t.id);
                    onOpen(false);
                  }}
                >
                  <span className="chrome-menu-opt-label">{t.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function CompactMenu({
  label,
  valueLabel,
  options,
  value,
  onChange,
  open,
  onOpen,
  icon,
  title,
  menuNote,
}) {
  const ref = useRef(null);
  useChromeMenuDismiss(open, onOpen, ref);

  return (
    <div className="chrome-menu" ref={ref}>
      <button
        type="button"
        className={`chrome-chip${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${valueLabel}`}
        title={title || `${label}: ${valueLabel}`}
        onClick={() => onOpen(!open)}
      >
        <span className="chrome-chip-icon">{icon}</span>
        <span className="chrome-chip-v">{valueLabel}</span>
        <span className="chrome-chip-caret">
          <IconChevron />
        </span>
      </button>
      {open && (
        <ul className="chrome-menu-list" role="listbox">
          {options.map((opt) => (
            <li key={opt.id}>
              <button
                type="button"
                role="option"
                aria-selected={opt.id === value}
                className={opt.id === value ? "active" : ""}
                onClick={() => {
                  onChange(opt.id);
                  onOpen(false);
                }}
              >
                {opt.icon ? (
                  <span className="chrome-menu-opt-icon" aria-hidden="true">
                    {opt.icon}
                  </span>
                ) : null}
                <span className="chrome-menu-opt-label">{opt.label}</span>
              </button>
            </li>
          ))}
          {menuNote ? (
            <li className="chrome-menu-note" role="note">
              {menuNote}
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

/**
 * Icon trigger → popover above with accordion option groups
 * (Agent + Router + Mode, or Image + Video / Base).
 * Section lists stay collapsed; click a section row to expand and pick.
 * Stays open across picks so several settings can be changed in one open.
 */
function GroupedChromeMenu({
  label,
  valueLabel,
  icon,
  title,
  open,
  onOpen,
  sections,
  /** `end` → popover right-aligned above the trigger (gen / Image+Video). */
  align = "start",
  /** Extra class on the menu root (e.g. composer model size bump). */
  className = "",
}) {
  const ref = useRef(null);
  const [expandedId, setExpandedId] = useState(null);
  useChromeMenuDismiss(open, onOpen, ref);

  useEffect(() => {
    if (!open) setExpandedId(null);
  }, [open]);

  return (
    <div
      className={`chrome-menu chrome-menu-grouped${align === "end" ? " chrome-menu-align-end" : ""}${className ? ` ${className}` : ""}`}
      ref={ref}
    >
      <button
        type="button"
        className={`ghost icon-btn chrome-chip chrome-chip-icon-only${open ? " open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${valueLabel}`}
        title={title || `${label}: ${valueLabel}`}
        onClick={() => onOpen(!open)}
      >
        <span className="chrome-chip-icon" aria-hidden="true">
          {icon}
        </span>
      </button>
      {open && (
        <div className="chrome-popover" role="dialog" aria-label={label}>
          {sections.map((sec) => {
            const expanded = expandedId === sec.id;
            return (
              <div
                key={sec.id}
                className={`chrome-popover-section${expanded ? " is-expanded" : ""}`}
              >
                <button
                  type="button"
                  className="chrome-popover-head"
                  aria-expanded={expanded}
                  aria-controls={`chrome-popover-list-${sec.id}`}
                  id={`chrome-popover-head-${sec.id}`}
                  onClick={() =>
                    setExpandedId((cur) => (cur === sec.id ? null : sec.id))
                  }
                >
                  {sec.icon ? (
                    <span className="chrome-popover-head-icon" aria-hidden="true">
                      {sec.icon}
                    </span>
                  ) : null}
                  <span className="chrome-popover-head-label">{sec.label}</span>
                  {sec.valueLabel ? (
                    <span className="chrome-popover-head-value">{sec.valueLabel}</span>
                  ) : null}
                  <span
                    className={`chrome-popover-head-caret${expanded ? " is-open" : ""}`}
                    aria-hidden="true"
                  >
                    <IconChevron />
                  </span>
                </button>
                {expanded ? (
                  <>
                    <ul
                      id={`chrome-popover-list-${sec.id}`}
                      className="chrome-popover-list"
                      role="listbox"
                      aria-label={sec.label}
                      aria-labelledby={`chrome-popover-head-${sec.id}`}
                    >
                      {sec.options.map((opt) => (
                        <li key={opt.id}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={opt.id === sec.value}
                            className={opt.id === sec.value ? "active" : ""}
                            disabled={opt.disabled}
                            onClick={() => {
                              if (opt.disabled) return;
                              sec.onChange(opt.id);
                            }}
                          >
                            {opt.icon ? (
                              <span className="chrome-menu-opt-icon" aria-hidden="true">
                                {opt.icon}
                              </span>
                            ) : null}
                            <span className="chrome-menu-opt-label">{opt.label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {sec.menuNote ? (
                      <p className="chrome-menu-note chrome-popover-note" role="note">
                        {sec.menuNote}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const storedSessions = readStoredSessions();
  const bootSession =
    storedSessions?.sessions?.find((s) => s.id === storedSessions.activeId) ||
    storedSessions?.sessions?.[0] ||
    blankSessionEntry();

  const [mock] = useState(() => isMockMode());
  /** `make mock-ui` / `npm run dev:mock` bake mock in — Exit cannot leave. */
  const mockLocked = import.meta.env.VITE_FREYA_MOCK === "true";
  const [tab, setTabState] = useState(readStoredTab);
  const [helpFocus, setHelpFocus] = useState(() => readHelpHash());
  const setTab = (next) => {
    setTabState(next);
    persistTab(next);
    if (next !== "help") {
      setHelpFocus(null);
      try {
        if (String(window.location.hash || "").startsWith("#help-")) {
          history.replaceState(null, "", window.location.pathname + window.location.search);
        }
      } catch {
        /* ignore */
      }
    }
  };
  const openHelp = (topic) => {
    const id = topic && String(topic).startsWith("help-") ? String(topic) : "help-overview";
    setHelpFocus(id);
    setTabState("help");
    persistTab("help");
    try {
      history.replaceState(null, "", `#${id}`);
    } catch {
      /* ignore */
    }
  };
  const [prompt, setPrompt] = useState(() => bootSession.prompt || "");
  const [busy, setBusy] = useState(false);
  /** Live transcript line while a chat turn is in flight. */
  const [chatStatus, setChatStatus] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState(() => bootSession.result ?? null);
  const [batchResults, setBatchResults] = useState(() =>
    Array.isArray(bootSession.results) ? bootSession.results : [],
  );
  const [styles, setStyles] = useState([]);
  const [gallery, setGallery] = useState([]);
  const [settings, setSettings] = useState(null);
  const [civitaiKey, setCivitaiKey] = useState("");
  const [openrouterKey, setOpenrouterKey] = useState("");
  const [orMetrics, setOrMetrics] = useState(null);
  const [orMetricsBusy, setOrMetricsBusy] = useState(false);
  const [privacyZdr, setPrivacyZdr] = useState(false);
  const [privacyDataCollection, setPrivacyDataCollection] = useState("allow");
  const [chatProviders, setChatProviders] = useState({ excluded: [], legacyOnly: null });
  const [chatProviderAvailable, setChatProviderAvailable] = useState([]);
  const [chatProviderSearch, setChatProviderSearch] = useState("");
  const [modelAlignment, setModelAlignment] = useState("balanced");
  const [allowNsfwLocal, setAllowNsfwLocal] = useState(false);
  const [instructionTone, setInstructionTone] = useState("warm");
  const [autoFallbacks, setAutoFallbacks] = useState(EMPTY_AUTO_FALLBACKS);
  /** Editable system prompts from GET /v1/settings → instructions[]. */
  const [instructions, setInstructions] = useState([]);
  const [instructionMode, setInstructionMode] = useState("converse");
  const [instructionDraft, setInstructionDraft] = useState("");
  const [instructionBusy, setInstructionBusy] = useState(false);
  /** Synced fingerprint of privacy/alignment — skips debounce PUT when unchanged. */
  const prefsFpRef = useRef("");
  const prefsReadyRef = useRef(false);
  const prefsDebounceRef = useRef(null);
  const prefsGenRef = useRef(0);
  const apiKeysDebounceRef = useRef(null);
  const apiKeysGenRef = useRef(0);

  const markPrivacyAlignmentSynced = (snapOrSettings) => {
    const snap =
      snapOrSettings?.privacy != null || snapOrSettings?.alignment != null
        ? privacyAlignmentFromSettings(snapOrSettings)
        : snapOrSettings;
    if (!snap) return;
    prefsFpRef.current = privacyAlignmentFingerprint(snap);
    prefsReadyRef.current = true;
  };

  const applyPrivacyAlignmentFromSettings = (st) => {
    if (!st) return;
    const snap = privacyAlignmentFromSettings(st);
    setPrivacyZdr(snap.privacy.zeroDataRetention);
    setPrivacyDataCollection(snap.privacy.dataCollection);
    setChatProviders(normalizeChatProviders(snap.privacy.chatProviders));
    setModelAlignment(snap.alignment.modelAlignment);
    setAllowNsfwLocal(snap.alignment.allowNsfwLocal);
    setInstructionTone(snap.alignment.instructionTone);
    setAutoFallbacks(normalizeAutoFallbacks(snap.autoFallbacks));
    markPrivacyAlignmentSynced(snap);
  };

  const applyInstructionsFromSettings = (st, preferredMode) => {
    const list = Array.isArray(st?.instructions) ? st.instructions : [];
    setInstructions(list);
    if (list.length === 0) {
      setInstructionDraft("");
      return;
    }
    const want = preferredMode || instructionMode;
    const match = list.find((i) => i.id === want) || list[0];
    setInstructionMode(match.id);
    setInstructionDraft(typeof match.text === "string" ? match.text : "");
  };
  const [studioToken, setStudioToken] = useState(
    () =>
      (typeof localStorage !== "undefined" && localStorage.getItem("freya.apiToken")) || "",
  );
  const [generatedToken, setGeneratedToken] = useState(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenCopyMsg, setTokenCopyMsg] = useState("");
  const [setupCmdCopyMsg, setSetupCmdCopyMsg] = useState("");
  const [workerHost, setWorkerHost] = useState(DEFAULT_WORKER_HOST);
  const [workerPort, setWorkerPort] = useState(DEFAULT_WORKER_PORT);
  const [workerUrlOverride, setWorkerUrlOverride] = useState("");
  const [useWorkerUrlOverride, setUseWorkerUrlOverride] = useState(false);
  const [workerStats, setWorkerStats] = useState(null);
  const [workerCtlBusy, setWorkerCtlBusy] = useState(false);
  const [civitaiQ, setCivitaiQ] = useState("");
  const [civitaiSearchLimit, setCivitaiSearchLimit] = useState(readCivitaiSearchLimit);
  const [civitaiSearchMore, setCivitaiSearchMore] = useState(false);
  const civitaiSearchSentinelRef = useRef(null);
  const civitaiSearchPagerRef = useRef({ key: "", cursor: null, done: true });
  const civitaiSearchFlightRef = useRef(false);
  const installedFingerprintRef = useRef("");
  const localCheckpointsFpRef = useRef("");
  const downloadJobsFingerprintRef = useRef("");
  const enrichAttemptedRef = useRef(new Set());
  /** Coalesce identical Freya→Civitai proxy GETs (detail + Favorites/Installed enrich). */
  const civitaiJsonFlightRef = useRef(new Map());
  const enrichTimerRef = useRef(null);
  const lastSucceededJobIdsRef = useRef(new Set());
  const [civitaiItems, setCivitaiItems] = useState([]);
  const [searchQueryLocal, setSearchQueryLocal] = useState("");
  const [searchAuthors, setSearchAuthors] = useState([]);
  const [searchTags, setSearchTags] = useState([]);
  const [searchTypesFilter, setSearchTypesFilter] = useState([]);
  const [searchModels, setSearchModels] = useState([]);
  const [searchSortLocal, setSearchSortLocal] = useState("downloads");
  const [searchGroupBy, setSearchGroupBy] = useState("none");
  const [favoritesQuery, setFavoritesQuery] = useState("");
  const [favoritesAuthors, setFavoritesAuthors] = useState([]);
  const [favoritesTags, setFavoritesTags] = useState([]);
  const [favoritesTypesFilter, setFavoritesTypesFilter] = useState([]);
  const [favoritesModels, setFavoritesModels] = useState([]);
  const [favoritesSort, setFavoritesSort] = useState("date");
  const [favoritesGroupBy, setFavoritesGroupBy] = useState("none");
  const [installedQuery, setInstalledQuery] = useState("");
  const [installedAuthors, setInstalledAuthors] = useState([]);
  const [installedTags, setInstalledTags] = useState([]);
  const [installedTypesFilter, setInstalledTypesFilter] = useState([]);
  const [installedModels, setInstalledModels] = useState([]);
  const [installedSort, setInstalledSort] = useState("date");
  const [installedGroupBy, setInstalledGroupBy] = useState("type");
  const [galleryQuery, setGalleryQuery] = useState("");
  const [galleryAuthors, setGalleryAuthors] = useState([]);
  const [galleryTags, setGalleryTags] = useState([]);
  const [galleryTypesFilter, setGalleryTypesFilter] = useState([]);
  const [galleryModels, setGalleryModels] = useState([]);
  const [gallerySort, setGallerySort] = useState("date");
  const [galleryGroupBy, setGalleryGroupBy] = useState("none");
  const [civitaiSubview, setCivitaiSubviewState] = useState(readStoredCivitaiSubview);
  /** Agent tab: suggestions table, Meta, or a Civitai library subview (search stays typed). */
  const [agentFocus, setAgentFocus] = useState("suggestions");
  const [genMeta, setGenMeta] = useState({
    sampler: "",
    cfg: "",
    steps: "",
    clipSkip: "",
    negativePrompt: "",
    seed: "",
    size: "",
    quantity: 1,
    source: "",
    sourceLabel: "",
    locked: false,
    lastSeed: null,
    samplerApplied: "",
    samplerNote: "",
    clipSkipApplied: null,
    enhance: "",
  });
  const genMetaRef = useRef(genMeta);
  genMetaRef.current = genMeta;
  const genMetaDirtyRef = useRef(false);
  const setCivitaiSubview = (next) => {
    setCivitaiSubviewState(next);
    persistCivitaiSubview(next);
  };
  const [favorites, setFavorites] = useState(readFavorites);

  useEffect(() => {
    setFavorites((prev) => {
      const next = dedupeFavoriteAssets(prev);
      if (next.length !== prev.length) {
        writeFavorites(next);
        return next;
      }
      return prev;
    });
  }, []);
  const [civitaiDetail, setCivitaiDetail] = useState(null);
  /** Last model the Agent Gallery should list community images for. */
  const [agentAsset, setAgentAsset] = useState(null);
  const [communityImages, setCommunityImages] = useState([]);
  const [communityBusy, setCommunityBusy] = useState(false);
  const [communityErr, setCommunityErr] = useState("");
  const [communityNote, setCommunityNote] = useState("");
  const [communityInstallId, setCommunityInstallId] = useState(null);
  const [communityMore, setCommunityMore] = useState(false);
  const [communityDetail, setCommunityDetail] = useState(null);
  /** Keys (`v:123` / `m:456`) for Civitai models known missing this session. */
  const [civitaiGone, setCivitaiGone] = useState(readCivitaiGoneMap);
  const isCivitaiGone = (item) => {
    const key = civitaiGoneKey(item);
    return Boolean(key && civitaiGone[key]);
  };
  const markCivitaiGone = (item, err) => {
    const fromErr = {
      versionId: err?.versionId ?? item?.versionId ?? item?.modelVersionId,
      modelId: err?.modelId ?? item?.modelId ?? item?.id,
    };
    const key = civitaiGoneKey(fromErr) || civitaiGoneKey(item);
    if (!key) return;
    setCivitaiGone((prev) => {
      if (prev[key]) return prev;
      const next = { ...prev, [key]: true };
      writeCivitaiGoneMap(next);
      return next;
    });
  };
  /** Only call from install paths — never from detail/enrich lookups. */
  const rememberMissingFromError = (item, err) => {
    // Structured install/version 404 only — never mark gone from free-text heuristics.
    if (err?.code !== CIVITAI_MISSING_CODE) return false;
    markCivitaiGone(item, err);
    return true;
  };
  const [imageFavorites, setImageFavorites] = useState(bootstrapImageFavorites);
  const [favoriteType, setFavoriteType] = useState("LORA");
  const communitySentinelRef = useRef(null);
  const communityPagerRef = useRef({ key: "", cursor: null, page: null, done: true });
  const communityFlightRef = useRef(false);
  const [civitaiDetailBusy, setCivitaiDetailBusy] = useState(false);
  const [detailImageIdx, setDetailImageIdx] = useState(0);
  const [downloadJobs, setDownloadJobs] = useState([]);
  const [installedAssets, setInstalledAssets] = useState([]);
  const [installedBusy, setInstalledBusy] = useState(false);
  const [activeBasePath, setActiveBasePath] = useState("");
  const [videoModels, setVideoModels] = useState(EMPTY_VIDEO_CATALOG);
  const [agentModels, setAgentModels] = useState(PLACEHOLDER_AGENT_MODELS);
  const [imageModels, setImageModels] = useState(PLACEHOLDER_IMAGE_MODELS);
  const [routerModels, setRouterModels] = useState(PLACEHOLDER_ROUTER_MODELS);
  /** True after a successful GET /v1/models (auth + OpenRouter). */
  const [modelsCatalogReady, setModelsCatalogReady] = useState(false);
  /** Public /v1/auth/status — drives Login banner without needing a bearer. */
  const [authStatus, setAuthStatus] = useState(null);
  const [showLogin, setShowLogin] = useState(false);
  const [loginUser, setLoginUser] = useState("admin");
  const [loginPass, setLoginPass] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [sessionUser, setSessionUser] = useState(readStoredUsername);
  const [sessionRole, setSessionRole] = useState(readStoredRole);
  const [authCta, setAuthCta] = useState("");
  const [adminUsers, setAdminUsers] = useState([]);
  const [adminUsersBusy, setAdminUsersBusy] = useState(false);
  const [adminUsersErr, setAdminUsersErr] = useState("");
  const workspaceSaveTimerRef = useRef(null);
  const [guidelinesAcked, setGuidelinesAcked] = useState(readGuidelinesAck);
  const [savedMsg, setSavedMsg] = useState("");
  /** Brief UI flash after Settings / Worker save — drives button checkmark + toast. */
  const [saveFlash, setSaveFlash] = useState(null);
  const saveFlashTimerRef = useRef(null);
  const [ideas, setIdeas] = useState(() =>
    Array.isArray(bootSession.ideas) ? bootSession.ideas : [],
  );
  const [suggestedLoras, setSuggestedLoras] = useState(() =>
    Array.isArray(bootSession.suggestedLoras) ? bootSession.suggestedLoras : [],
  );
  const [suggestNote, setSuggestNote] = useState(() => bootSession.suggestNote || "");
  const [civitaiQuery, setCivitaiQuery] = useState(() => bootSession.civitaiQuery || "");
  const [modelBrief, setModelBrief] = useState(() => bootSession.modelBrief || "");
  const [session, setSession] = useState(() => normalizeSession(bootSession.session));
  const [automationMode, setAutomationMode] = useState(readStoredMode);
  const storedModels = readStoredModels();
  const [agentModel, setAgentModel] = useState(storedModels.agentModel);
  const [imageModel, setImageModel] = useState(storedModels.imageModel);
  const [videoModel, setVideoModel] = useState(
    typeof storedModels.videoModel === "string" && storedModels.videoModel.trim()
      ? storedModels.videoModel.trim()
      : AUTO_VIDEO.id,
  );
  const [routerModel, setRouterModel] = useState(storedModels.routerModel);
  const [generateBackend, setGenerateBackend] = useState(readGenerateBackend);
  const [localCheckpoints, setLocalCheckpoints] = useState([]);
  const [localBaseModel, setLocalBaseModel] = useState("");
  const [localBaseFamily, setLocalBaseFamily] = useState("");
  const [localBaseBusy, setLocalBaseBusy] = useState(false);
  const [pendingPlan, setPendingPlan] = useState(() => bootSession.pendingPlan ?? null);
  const [pendingQuestion, setPendingQuestion] = useState(
    () => bootSession.pendingQuestion ?? null,
  );
  const [sessionLog, setSessionLog] = useState(() =>
    Array.isArray(bootSession.sessionLog) ? bootSession.sessionLog : [],
  );
  const [menuOpen, setMenuOpen] = useState(null);
  const [theme, setTheme] = useState(resolveInitialTheme);
  const [sidebarOpen, setSidebarOpen] = useState(readStoredSidebarOpen);
  const [workspaceSplit, setWorkspaceSplit] = useState(readStoredWorkspaceSplit);
  const [workspaceResizing, setWorkspaceResizing] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState(
    () => bootSession.id || makeSessionId(),
  );
  const [sessions, setSessions] = useState(() =>
    storedSessions?.sessions?.length ? storedSessions.sessions : [bootSession],
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [archivedOpen, setArchivedOpen] = useState(() => {
    const active = storedSessions?.sessions?.find((s) => s.id === storedSessions.activeId);
    return !!active?.archived;
  });
  const sessionsRef = useRef(sessions);
  const activeIdRef = useRef(activeSessionId);
  const timelineRef = useRef(null);
  const workspaceRef = useRef(null);
  const workspaceSplitRef = useRef(workspaceSplit);
  const civitaiAbortRef = useRef(null);
  /** AbortController for the in-flight composer chat turn (Stop). */
  const chatAbortRef = useRef(null);
  const pinUseLockRef = useRef(new Set());
  const lastCivitaiSearchQRef = useRef("");

  const flashSave = (kind, msg) => {
    setSavedMsg(msg);
    setSaveFlash(kind);
    if (saveFlashTimerRef.current) clearTimeout(saveFlashTimerRef.current);
    saveFlashTimerRef.current = setTimeout(() => {
      setSaveFlash(null);
      setSavedMsg("");
      saveFlashTimerRef.current = null;
    }, 2800);
  };

  useEffect(() => {
    return () => {
      if (saveFlashTimerRef.current) clearTimeout(saveFlashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    workspaceSplitRef.current = workspaceSplit;
  }, [workspaceSplit]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    activeIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const onKey = (e) => {
      if (e.key === "Escape") setConfirmDeleteId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDeleteId]);

  // Apply theme to <html data-theme>; persistence happens only on toggle,
  // so an unsaved preference keeps following the system.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#0e1418" : "#f6f1e4");
  }, [theme]);

  // Follow system changes until the user picks a theme explicitly.
  useEffect(() => {
    if (readStoredTheme()) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (e) => {
      // Ignore OS changes after an explicit toggle writes freya.theme.
      if (readStoredTheme()) return;
      setTheme(e.matches ? "light" : "dark");
    };
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  };

  /** Featured style example from /v1/styles (styles[0]) — same text the Agent tab shows. */
  const examplePrompt = styles[0]?.examplePrompt || BEGINNER_EXAMPLE;
  const exampleCivitaiQuery = demoCivitaiQuery(examplePrompt);

  const snapshotCurrent = (id = activeIdRef.current) => {
    const prev = sessionsRef.current.find((s) => s.id === id);
    const now = new Date().toISOString();
    return {
      ...(prev || {}),
      id,
      title: sessionTitleFrom(prompt, session),
      subject: (session.subject || "").trim() || sessionTitleFrom(prompt, session),
      summary: (session.summary || "").trim() || sessionSubjectSummary(prompt, session).summary,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      archived: !!prev?.archived,
      prompt,
      session: {
        goal: session.goal || "",
        subject: session.subject || "",
        summary: session.summary || "",
        pinnedLoras: session.pinnedLoras || [],
        turns: session.turns || [],
        messages: session.messages || [],
        sessionNote: session.sessionNote || "",
      },
      ideas,
      suggestedLoras,
      suggestNote,
      civitaiQuery,
      result,
      results: batchResults,
      modelBrief,
      pendingPlan,
      pendingQuestion,
      sessionLog,
    };
  };

  const applySessionEntry = (entry) => {
    setPrompt(entry.prompt || "");
    setSession(normalizeSession(entry.session));
    setIdeas(Array.isArray(entry.ideas) ? entry.ideas : []);
    setSuggestedLoras(Array.isArray(entry.suggestedLoras) ? entry.suggestedLoras : []);
    setSuggestNote(entry.suggestNote || "");
    setCivitaiQuery(entry.civitaiQuery || "");
    if (entry.civitaiQuery) {
      setCivitaiQ(entry.civitaiQuery);
      setSearchQueryLocal(entry.civitaiQuery);
    }
    setResult(entry.result ?? null);
    setBatchResults(Array.isArray(entry.results) ? entry.results : []);
    setModelBrief(entry.modelBrief || "");
    setPendingPlan(entry.pendingPlan ?? null);
    setPendingQuestion(entry.pendingQuestion ?? null);
    setSessionLog(Array.isArray(entry.sessionLog) ? entry.sessionLog : []);
    setError("");
    setSavedMsg("");
  };

  const upsertSessionList = (snap, list = sessionsRef.current) => {
    const idx = list.findIndex((s) => s.id === snap.id);
    if (idx === -1) return [snap, ...list];
    const prev = list[idx];
    const next = [...list];
    next[idx] = {
      ...prev,
      ...snap,
      createdAt: prev.createdAt || snap.createdAt,
      archived: snap.archived != null ? !!snap.archived : !!prev.archived,
    };
    return next;
  };

  const persistAll = (activeId, list) => {
    setSessions(list);
    sessionsRef.current = list;
    activeIdRef.current = activeId;
    persistSessionsStore(activeId, list);
  };

  /** Drop an in-flight composer turn when leaving the session (Stop / busy lock). */
  const abortActiveChatTurn = () => {
    const ac = chatAbortRef.current;
    if (ac) {
      ac.abort();
      chatAbortRef.current = null;
    }
    setChatStatus("");
    setBusy(false);
  };

  const startNewSession = () => {
    setConfirmDeleteId(null);
    abortActiveChatTurn();
    const snap = snapshotCurrent();
    const blank = blankSessionEntry();
    const list = [blank, ...upsertSessionList(snap).filter((s) => s.id !== blank.id)];
    persistAll(blank.id, list);
    setActiveSessionId(blank.id);
    applySessionEntry(blank);
    setTab("gallery");
    setSavedMsg("Started a new session.");
  };

  const switchSession = (id) => {
    if (!id || id === activeSessionId) return;
    const target = sessionsRef.current.find((s) => s.id === id);
    if (!target) return;
    setConfirmDeleteId(null);
    abortActiveChatTurn();
    const snap = snapshotCurrent();
    const list = upsertSessionList(snap);
    persistAll(id, list);
    setActiveSessionId(id);
    applySessionEntry(target);
    if (target.archived) setArchivedOpen(true);
    setTab("gallery");
  };

  /** Hide from the active list. Session record stays in localStorage. */
  const setSessionArchived = (id, archived) => {
    if (!id) return;
    setConfirmDeleteId(null);
    const now = new Date().toISOString();
    const currentId = activeIdRef.current;
    let list = sessionsRef.current;
    if (id === currentId) {
      list = upsertSessionList({ ...snapshotCurrent(id), archived: !!archived, updatedAt: now }, list);
    } else {
      list = upsertSessionList(snapshotCurrent(currentId), list).map((s) =>
        s.id === id ? { ...s, archived: !!archived, updatedAt: now } : s,
      );
    }
    if (archived && id === currentId) {
      const fallback = list.find((s) => s.id !== id && !s.archived);
      if (fallback) {
        persistAll(fallback.id, list);
        setActiveSessionId(fallback.id);
        applySessionEntry(fallback);
      } else {
        const blank = blankSessionEntry();
        const next = [blank, ...list.filter((s) => s.id !== blank.id)];
        persistAll(blank.id, next);
        setActiveSessionId(blank.id);
        applySessionEntry(blank);
      }
      setArchivedOpen(true);
      setSavedMsg("Archived.");
      return;
    }
    persistAll(currentId, list);
    if (archived) setArchivedOpen(true);
    setSavedMsg(archived ? "Archived." : "Unarchived.");
  };

  /** Drop the session record only. Gallery images stay; they are not owned by the session. */
  const deleteSession = (id) => {
    if (!id) return;
    setConfirmDeleteId(null);
    const currentId = activeIdRef.current;
    let list = sessionsRef.current.filter((s) => s.id !== id);
    if (id !== currentId) {
      list = upsertSessionList(snapshotCurrent(currentId), list);
      if (!list.length) list = [blankSessionEntry()];
      const nextId = list.some((s) => s.id === currentId) ? currentId : list[0].id;
      persistAll(nextId, list);
      if (nextId !== currentId) {
        const next = list.find((s) => s.id === nextId);
        setActiveSessionId(nextId);
        if (next) applySessionEntry(next);
      }
      setSavedMsg("Deleted.");
      return;
    }
    const fallback = list.find((s) => !s.archived);
    if (fallback) {
      persistAll(fallback.id, list);
      setActiveSessionId(fallback.id);
      applySessionEntry(fallback);
    } else {
      const blank = blankSessionEntry();
      persistAll(blank.id, [blank, ...list]);
      setActiveSessionId(blank.id);
      applySessionEntry(blank);
    }
    setSavedMsg("Deleted.");
  };

  const setSidebar = (open) => {
    setSidebarOpen(open);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, open ? "1" : "0");
    } catch {
      /* ignore */
    }
  };

  const clampWorkspaceSplit = (clientX) => {
    const el = workspaceRef.current;
    if (!el) return workspaceSplitRef.current;
    const rect = el.getBoundingClientRect();
    const gutter = 6;
    const usable = Math.max(1, rect.width - gutter);
    const minLeftPct = (WORKSPACE_SPLIT_MIN_LEFT_PX / usable) * 100;
    const minRightPct = (WORKSPACE_SPLIT_MIN_RIGHT_PX / usable) * 100;
    const raw = ((clientX - rect.left) / usable) * 100;
    const lo = Math.min(minLeftPct, 85);
    const hi = Math.max(100 - Math.min(minRightPct, 85), lo);
    return Math.min(hi, Math.max(lo, raw));
  };

  const onWorkspaceSplitPointerDown = (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture?.(e.pointerId);
    setWorkspaceResizing(true);
    const pct = clampWorkspaceSplit(e.clientX);
    workspaceSplitRef.current = pct;
    setWorkspaceSplit(pct);

    const onMove = (ev) => {
      const next = clampWorkspaceSplit(ev.clientX);
      workspaceSplitRef.current = next;
      setWorkspaceSplit(next);
    };
    const onUp = (ev) => {
      handle.releasePointerCapture?.(ev.pointerId);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setWorkspaceResizing(false);
      persistWorkspaceSplit(workspaceSplitRef.current);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const onWorkspaceSplitKeyDown = (e) => {
    const step = e.shiftKey ? 5 : 2;
    let next = workspaceSplitRef.current;
    if (e.key === "ArrowLeft") next -= step;
    else if (e.key === "ArrowRight") next += step;
    else if (e.key === "Home") next = 20;
    else if (e.key === "End") next = 80;
    else return;
    e.preventDefault();
    const el = workspaceRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const gutter = 6;
      const usable = Math.max(1, rect.width - gutter);
      const minLeftPct = (WORKSPACE_SPLIT_MIN_LEFT_PX / usable) * 100;
      const minRightPct = (WORKSPACE_SPLIT_MIN_RIGHT_PX / usable) * 100;
      next = Math.min(100 - Math.min(minRightPct, 85), Math.max(Math.min(minLeftPct, 85), next));
    } else {
      next = Math.min(80, Math.max(20, next));
    }
    workspaceSplitRef.current = next;
    setWorkspaceSplit(next);
    persistWorkspaceSplit(next);
  };

  // Keep the active session entry fresh for reload / switch (mock persistence).
  useEffect(() => {
    const snap = snapshotCurrent();
    const list = upsertSessionList(snap);
    sessionsRef.current = list;
    setSessions(list);
    persistSessionsStore(activeSessionId, list);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional sync of live working set
  }, [
    activeSessionId,
    prompt,
    session,
    ideas,
    suggestedLoras,
    suggestNote,
    civitaiQuery,
    result,
    batchResults,
    modelBrief,
    pendingPlan,
    pendingQuestion,
    sessionLog,
  ]);

  const applyModelCatalog = (models) => {
    const videoOpts = catalogToOptions(
      (Array.isArray(models?.video) ? models.video : []).filter(
        (m) =>
          m?.id &&
          !String(m.id).startsWith("openrouter/") &&
          !String(m.id).includes("heygen") &&
          !String(m.id).includes("avatar") &&
          String(m.modality || "video").toLowerCase() === "video",
      ),
      { auto: AUTO_VIDEO },
    );
    setVideoModels(videoOpts.length ? videoOpts : EMPTY_VIDEO_CATALOG);
    const chatRows = (Array.isArray(models?.chat) ? models.chat : []).filter(
      (m) => !m?.modality || String(m.modality).toLowerCase() === "chat",
    );
    const routerRows = (Array.isArray(models?.router) ? models.router : []).filter(
      (m) => !m?.modality || String(m.modality).toLowerCase() === "chat",
    );
    const imageRows = (Array.isArray(models?.openrouter) ? models.openrouter : []).filter(
      (m) => m?.id && !String(m.id).startsWith("openrouter/") && String(m.modality || "image").toLowerCase() === "image",
    );
    setAgentModels(catalogToOptions(chatRows, { auto: AUTO_AGENT }));
    setImageModels(catalogToOptions(imageRows, { auto: AUTO_IMAGE }));
    setRouterModels(catalogToOptions(routerRows, { auto: AUTO_ROUTER }));
    const avail = Array.isArray(models?.chatProviders?.available)
      ? models.chatProviders.available
          .map((s) => String(s || "").trim().toLowerCase())
          .filter(Boolean)
          .sort()
      : [];
    if (avail.length) setChatProviderAvailable(avail);
    setModelsCatalogReady(true);
  };

  /** GET /v1/models → picker catalogs (privacy/alignment already applied server-side). */
  const refreshModels = async () => {
    try {
      applyModelCatalog(await api("/v1/models"));
    } catch {
      /* No auth / OpenRouter / fetch — Auto-only until a real catalog arrives.
         Persisted agent/image ids stay in state for restore after a successful load. */
      setAgentModels(PLACEHOLDER_AGENT_MODELS);
      setImageModels(PLACEHOLDER_IMAGE_MODELS);
      setRouterModels(PLACEHOLDER_ROUTER_MODELS);
      setVideoModels([]);
      setModelsCatalogReady(false);
    }
  };

  const cancelPrefsAutosave = () => {
    if (prefsDebounceRef.current) {
      clearTimeout(prefsDebounceRef.current);
      prefsDebounceRef.current = null;
    }
    prefsGenRef.current += 1;
    if (apiKeysDebounceRef.current) {
      clearTimeout(apiKeysDebounceRef.current);
      apiKeysDebounceRef.current = null;
    }
    apiKeysGenRef.current += 1;
  };

  const refreshAuthStatus = async () => {
    if (mock) {
      const st = {
        authRequired: false,
        adminLoginConfigured: true,
        apiTokenConfigured: false,
        openRouterConfigured: true,
        adminUsername: "admin",
        note: "Mock mode — sign-in optional.",
      };
      setAuthStatus(st);
      return st;
    }
    try {
      const st = await api("/v1/auth/status");
      setAuthStatus(st);
      if (st.adminUsername) setLoginUser(st.adminUsername);
      if (st.authRequired && !hasBrowserBearer()) {
        setShowLogin(true);
        setAuthCta(AUTH_SIGN_IN_HINT);
      }
      return st;
    } catch {
      /* health-only clusters may lack the route during rolling deploys */
      return null;
    }
  };

  const refresh = async () => {
    const st = await refreshAuthStatus();
    // Without a browser bearer, skip protected calls so the UI stays honest (locked).
    if (!mock && st?.authRequired && !hasBrowserBearer()) {
      setModelsCatalogReady(false);
      setAgentModels(PLACEHOLDER_AGENT_MODELS);
      setImageModels(PLACEHOLDER_IMAGE_MODELS);
      setRouterModels(PLACEHOLDER_ROUTER_MODELS);
      setVideoModels([]);
      setError("");
      return;
    }
    // Studio payload and OpenRouter catalogs are independent: a 401/failure on
    // styles/gallery must not skip model discovery once a bearer is present.
    try {
      const [s, st, g] = await Promise.all([
        api("/v1/styles"),
        api("/v1/settings"),
        api("/v1/gallery"),
      ]);
      const items = s.items || [];
      setStyles(items);
      setSettings(st);
      applyPrivacyAlignmentFromSettings(st);
      applyInstructionsFromSettings(st);
      if (typeof st.chatModel === "string" && st.chatModel.trim()) {
        setAgentModel(st.chatModel.trim());
      }
      if (typeof st.imageModel === "string" && st.imageModel.trim()) {
        setImageModel(st.imageModel.trim());
      }
      if (typeof st.routerModel === "string" && st.routerModel.trim()) {
        setRouterModel(st.routerModel.trim());
      }
      persistModels(
        st.chatModel || agentModel,
        st.imageModel || imageModel,
        st.routerModel || routerModel,
        st.studio?.videoModel || videoModel,
      );
      applyStudioFromSettings(st);
      {
        const ep = parseWorkerEndpoint(st.diffusionWorkerUrl || "");
        setWorkerHost(ep.host);
        setWorkerPort(ep.port);
        setWorkerUrlOverride(ep.advancedUrl);
        setUseWorkerUrlOverride(ep.useAdvanced);
      }
      setGallery(g.items || []);
      setError("");
      setAuthCta("");
      void refreshGenMeta();
      void loadWorkspaceFromServer();
      // API keys live on the server when user auth is enabled — never keep them in the tab.
      if (authStatus?.authRequired) {
        setOpenrouterKey("");
        setCivitaiKey("");
      }
    } catch (e) {
      setError(e.message);
    }
    await refreshModels();
  };

  const applyGenMeta = (data) => {
    const s = data?.settings || data || {};
    const next = {
      sampler: s.sampler || "",
      cfg: s.cfg ?? "",
      steps: s.steps ?? "",
      clipSkip: s.clipSkip ?? "",
      negativePrompt: s.negativePrompt || "",
      seed: s.seed ?? "",
      size: s.size || "",
      quantity: s.quantity || 1,
      source: s.source || "",
      sourceLabel: s.sourceLabel || "",
      locked: Boolean(s.locked),
      lastSeed: s.lastSeed ?? null,
      samplerApplied: s.samplerApplied || "",
      samplerNote: s.samplerNote || "",
      clipSkipApplied: s.clipSkipApplied ?? null,
      enhance: s.enhance || "",
    };
    genMetaDirtyRef.current = false;
    genMetaRef.current = next;
    setGenMeta(next);
  };

  const refreshGenMeta = async () => {
    try {
      applyGenMeta(await api("/v1/generation-meta"));
    } catch {
      /* panel keeps the last values */
    }
  };

  const genMetaBody = (form, extra = {}) => {
    const num = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));
    const body = {
      sampler: form.sampler || null,
      cfg: num(form.cfg),
      steps: num(form.steps),
      clipSkip: num(form.clipSkip),
      negativePrompt: form.negativePrompt || "",
      seed: form.seed === "" || form.seed == null ? null : num(form.seed),
      clearSeed: form.seed === "" || form.seed == null,
      size: form.size || null,
      quantity: num(form.quantity) || 1,
      enhance: form.enhance === "off" ? "off" : null,
    };
    if (extra.source) body.source = extra.source;
    if (extra.sourceLabel) body.sourceLabel = extra.sourceLabel;
    return body;
  };

  const saveGenMeta = async (form, extra) => {
    const data = await api("/v1/generation-meta", {
      method: "PUT",
      body: JSON.stringify(genMetaBody(form, extra)),
    });
    applyGenMeta(data);
    return data;
  };

  const flushGenMeta = async () => {
    if (!genMetaDirtyRef.current) return;
    try {
      await saveGenMeta(genMetaRef.current);
    } catch {
      /* the next generate still sends the form fields */
    }
  };

  const patchGenMeta = (partial) => {
    genMetaDirtyRef.current = true;
    setGenMeta((prev) => {
      const next = { ...prev, ...partial, source: "user", sourceLabel: "Hand edit", locked: true };
      genMetaRef.current = next;
      return next;
    });
  };

  const useExampleMeta = async () => {
    try {
      applyGenMeta(await api("/v1/generation-meta/recommend", { method: "POST", body: "{}" }));
    } catch (e) {
      setError(e.message);
    }
  };

  /** Wipe composer prompt, Agent Meta, enhance, seed, and pinned LoRAs (same as gallery Clear). */
  const resetReproductionInputs = async ({ quiet = false } = {}) => {
    setPrompt("");
    setCommunityErr("");
    if (!quiet) setSavedMsg("");
    const next = { ...BLANK_GEN_META };
    genMetaDirtyRef.current = true;
    genMetaRef.current = next;
    setGenMeta(next);
    setSession((prev) => {
      void persistStudio({ pinnedLoras: [] });
      return { ...prev, pinnedLoras: [], sessionNote: "" };
    });
    try {
      await saveGenMeta(next);
    } catch {
      /* form and session state are already cleared */
    }
    if (quiet) {
      setCommunityNote("");
    } else {
      setCommunityNote(
        "Cleared the prompt, negative prompt, generation meta (enhance, seed, sampler fields), and pinned LoRAs.",
      );
    }
  };

  const clearReproductionInputs = () => resetReproductionInputs({ quiet: false });

  const submitLogin = async (e) => {
    e?.preventDefault?.();
    setLoginBusy(true);
    setLoginError("");
    try {
      const res = await api("/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });
      const tok = res.token || "";
      const who = res.username || loginUser || "admin";
      const role = res.role || "admin";
      localStorage.setItem("freya.apiToken", tok);
      localStorage.setItem("freya.username", who);
      localStorage.setItem("freya.displayName", res.displayName || who);
      localStorage.setItem("freya.role", role);
      localStorage.setItem("freya.authMethod", "admin");
      setStudioToken(tok);
      setSessionUser(res.displayName || who);
      setSessionRole(role);
      setLoginPass("");
      setShowLogin(false);
      setAuthCta("");
      setSavedMsg(res.note || "Signed in.");
      if (!readGuidelinesAck()) setGuidelinesAcked(false);
      await refresh();
      await loadWorkspaceFromServer();
    } catch (err) {
      setLoginError(err.message || "Sign-in failed");
    } finally {
      setLoginBusy(false);
    }
  };

  /** Coder/Rancher-style: leave Freya login, Authentik, then /v1/auth/sso mints the bearer. */
  const startAuthentikSso = () => {
    if (mock) {
      setLoginError("Authentik SSO is not available in mock mode.");
      return;
    }
    const rd = encodeURIComponent(`${window.location.origin}${SSO_CALLBACK_PATH}`);
    window.location.assign(`${AUTHENTIK_START}?rd=${rd}`);
  };

  const acceptGuidelines = () => {
    persistGuidelinesAck();
    setGuidelinesAcked(true);
    // No sticky status under the prompt — Guidelines tab still shows “Acknowledged”.
  };

  const signOut = async () => {
    const method = localStorage.getItem("freya.authMethod");
    const tok = localStorage.getItem("freya.apiToken");
    try {
      if (tok && !mock) {
        await api("/v1/auth/logout", { method: "POST", body: "{}" });
      }
    } catch {
      /* still clear local session */
    }
    localStorage.removeItem("freya.apiToken");
    localStorage.removeItem("freya.username");
    localStorage.removeItem("freya.displayName");
    localStorage.removeItem("freya.role");
    localStorage.removeItem("freya.authMethod");
    setStudioToken("");
    setSessionUser("");
    setSessionRole("");
    setOpenrouterKey("");
    setCivitaiKey("");
    setModelsCatalogReady(false);
    setAgentModels(PLACEHOLDER_AGENT_MODELS);
    setImageModels(PLACEHOLDER_IMAGE_MODELS);
    setRouterModels(PLACEHOLDER_ROUTER_MODELS);
    setShowLogin(true);
    setAuthCta(AUTH_SIGN_IN_HINT);
    setSavedMsg("");
    setTab("agent");
    // Authentik SSO: end IdP session then land back on Freya login.
    if (!mock && method === "sso") {
      const rd = encodeURIComponent(`${window.location.origin}/`);
      window.location.assign(`${AUTHENTIK_SIGN_OUT}?rd=${rd}`);
      return;
    }
  };

  const ssoSignOut = () => {
    void signOut();
  };

  const userAuthEnabled = Boolean(authStatus?.authRequired);
  const isAdmin =
    !userAuthEnabled ||
    String(sessionRole || "").toLowerCase() === "admin" ||
    mock;

  const visibleTabs = STUDIO_TABS.filter((t) => {
    if (!userAuthEnabled || isAdmin) {
      // Admin tab only when user auth is on.
      if (t === "admin") return userAuthEnabled && isAdmin;
      return true;
    }
    return !ADMIN_ONLY_TABS.has(t);
  });

  const loadWorkspaceFromServer = async () => {
    if (mock || !hasBrowserBearer()) return;
    try {
      const me = await api("/v1/auth/me");
      if (me?.username) {
        setSessionUser(me.displayName || me.username);
        setSessionRole(me.role || "");
        localStorage.setItem("freya.username", me.username);
        localStorage.setItem("freya.displayName", me.displayName || me.username);
        localStorage.setItem("freya.role", me.role || "");
      }
      const ws = await api("/v1/me/workspace");
      if (ws?.guidelinesAck) {
        persistGuidelinesAck();
        setGuidelinesAcked(true);
      }
      if (Array.isArray(ws?.favorites) && ws.favorites.length) {
        setFavorites(dedupeFavoriteAssets(ws.favorites));
      }
      if (Array.isArray(ws?.imageFavorites) && ws.imageFavorites.length) {
        setImageFavorites(ws.imageFavorites);
      }
      if (ws?.automationMode && AUTOMATION_MODES.includes(ws.automationMode)) {
        setAutomationMode(ws.automationMode);
      }
      if (ws?.generateBackend === "local" || ws?.generateBackend === "cloud") {
        setGenerateBackend(ws.generateBackend);
      }
      if (ws?.sessions && Array.isArray(ws.sessions) && ws.sessions.length) {
        const list = ws.sessions.map((entry) => {
          if (entry?.session) {
            return {
              ...entry,
              id: entry.id || makeSessionId(),
              title: entry.title || "Session",
              archived: Boolean(entry.archived),
              session: normalizeSession(entry.session),
            };
          }
          return {
            id: entry?.id || makeSessionId(),
            title: entry?.title || "Session",
            archived: Boolean(entry?.archived),
            session: normalizeSession(entry),
          };
        });
        const activeId =
          ws.activeSessionId && list.some((s) => s.id === ws.activeSessionId)
            ? ws.activeSessionId
            : list[0].id;
        setSessions(list);
        setActiveSessionId(activeId);
        persistSessionsStore(activeId, list);
      }
      if (ws?.studio) {
        applyStudioFromSettings({ studio: ws.studio });
      }
    } catch {
      /* first login / older API */
    }
  };

  const scheduleWorkspaceSave = () => {
    if (mock || !userAuthEnabled || !hasBrowserBearer()) return;
    if (workspaceSaveTimerRef.current) clearTimeout(workspaceSaveTimerRef.current);
    workspaceSaveTimerRef.current = setTimeout(async () => {
      workspaceSaveTimerRef.current = null;
      try {
        await api("/v1/me/workspace", {
          method: "PUT",
          body: JSON.stringify({
            activeSessionId,
            sessions,
            favorites,
            imageFavorites,
            studio: {
              generateBackend,
              videoModel,
              automationMode,
              favorites,
              pinnedLoras: session?.pinnedLoras || [],
              generation: genMetaRef.current || {},
            },
            guidelinesAck: guidelinesAcked,
            automationMode,
            generateBackend,
          }),
        });
      } catch {
        /* non-fatal */
      }
    }, 800);
  };

  useEffect(() => {
    if (userAuthEnabled && !isAdmin && ADMIN_ONLY_TABS.has(tab)) {
      setTab("agent");
    }
  }, [userAuthEnabled, isAdmin, tab]);

  useEffect(() => {
    scheduleWorkspaceSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    userAuthEnabled,
    activeSessionId,
    sessions,
    favorites,
    imageFavorites,
    automationMode,
    generateBackend,
    guidelinesAcked,
    session?.pinnedLoras,
  ]);

  const refreshAdminUsers = async () => {
    if (!isAdmin || mock) return;
    setAdminUsersBusy(true);
    setAdminUsersErr("");
    try {
      const res = await api("/v1/admin/users");
      setAdminUsers(Array.isArray(res?.users) ? res.users : []);
    } catch (e) {
      setAdminUsersErr(e.message || "Failed to load users");
    } finally {
      setAdminUsersBusy(false);
    }
  };

  useEffect(() => {
    if (tab === "admin" && isAdmin) void refreshAdminUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, isAdmin]);

  const isFavorite = (item) => favorites.some((f) => favoriteAssetsMatch(f, item));

  const toggleFavorite = (item) => {
    setFavorites((prev) => {
      const exists = prev.some((f) => favoriteAssetsMatch(f, item));
      const next = exists
        ? prev.filter((f) => !favoriteAssetsMatch(f, item))
        : dedupeFavoriteAssets([favoriteRecordFromItem(item), ...prev]).slice(0, 200);
      writeFavorites(next);
      void persistStudio({ favorites: next });
      return next;
    });
  };

  const closeCivitaiDetail = () => {
    setCivitaiDetail(null);
    setDetailImageIdx(0);
  };

  const rememberAgentAsset = (item, versionId) => {
    if (!item) return;
    const modelId = resolveCivitaiModelId(item);
    const raw = versionId ?? item.versionId ?? item.modelVersionId;
    const modelVersionId = raw != null && Number(raw) > 0 ? Number(raw) : null;
    if (modelId == null && modelVersionId == null) return;
    setAgentAsset({
      modelId: modelId ?? null,
      modelVersionId,
      name: item.name || "This model",
    });
  };

  const openAssetGallery = (item, versionId) => {
    rememberAgentAsset(item, versionId);
    setCivitaiDetail(null);
    setDetailImageIdx(0);
    setCommunityDetail(null);
    setTab("agent");
    setAgentFocus("gallery");
  };

  const selectCivitaiVariant = (versionId, fileId) => {
    let nextModel = null;
    setCivitaiDetail((prev) => {
      if (!prev?.model) return prev;
      nextModel = applyCivitaiVariant(prev.model, versionId, fileId);
      return { ...prev, model: nextModel };
    });
    if (nextModel) rememberAgentAsset(nextModel, versionId);
    setDetailImageIdx(0);
  };

  const openCivitaiDetail = async (item) => {
    if (!item?.id && !item?.name && !item?.path) return;
    setCivitaiDetailBusy(true);
    setDetailImageIdx(0);
    let civitaiId = resolveCivitaiModelId(item);
    const versionId = item.versionId != null && item.versionId !== "" ? item.versionId : null;
    const canFetch = Boolean(settings?.civitaiConfigured);
    const willFetch = canFetch && (civitaiId != null || versionId != null);
    const thumbHint = pickCivitaiThumb(
      { ...item, modelId: civitaiId ?? item.modelId, versionId },
      favorites,
    );
    const initial = applyCivitaiVariant(
      {
        ...item,
        modelId: civitaiId ?? item.modelId,
        thumbnailUrl: thumbHint || item.thumbnailUrl,
        localAsset: Boolean(item.path) && !willFetch,
      },
      item.versionId,
      item.fileId,
    );
    rememberAgentAsset(initial, versionId);
    setCivitaiDetail({
      model: initial,
      related: [],
      loading: willFetch,
      localOnly: !willFetch && Boolean(item.path),
    });
    try {
      if (willFetch) {
        let data;
        if (civitaiId != null) {
          try {
            data = await fetchCivitaiJson(`/v1/civitai/models/${civitaiId}`);
          } catch (err) {
            // Chat cards sometimes carry a version id where a model id belongs.
            if (versionId == null) throw err;
            data = await fetchCivitaiJson(`/v1/civitai/model-versions/${versionId}`);
          }
        } else {
          // Installed sidecars often have versionId but null modelId — resolve via version.
          data = await fetchCivitaiJson(`/v1/civitai/model-versions/${versionId}`);
        }
        // Accept nested { model, related } or a flat detail payload.
        const model = data.model || data;
        const related = Array.isArray(data.related)
          ? data.related
          : Array.isArray(model.related)
            ? model.related
            : [];
        const resolvedId = model.id ?? model.modelId ?? civitaiId;
        if (resolvedId != null) civitaiId = resolvedId;
        const merged = applyCivitaiVariant(
          {
            ...item,
            ...model,
            modelId: civitaiId,
            id: civitaiId ?? model.id ?? item.id,
            path: item.path || model.path,
            thumbnailUrl:
              model.thumbnailUrl ||
              model.imageUrls?.[0] ||
              thumbHint ||
              item.thumbnailUrl,
          },
          item.versionId ?? model.versionId,
          item.fileId ?? model.fileId,
        );
        const resolvedThumb = merged.thumbnailUrl || merged.imageUrls?.[0] || null;
        rememberCivitaiThumb(
          { modelId: civitaiId, versionId: merged.versionId ?? versionId },
          resolvedThumb,
        );
        if (item.path && resolvedThumb) {
          setInstalledAssets((prev) =>
            prev.map((a) =>
              a.path === item.path
                ? {
                    ...a,
                    thumbnailUrl: a.thumbnailUrl || resolvedThumb,
                    modelId: a.modelId ?? civitaiId ?? null,
                    imageUrls: a.imageUrls?.length ? a.imageUrls : merged.imageUrls,
                  }
                : a,
            ),
          );
        }
        rememberAgentAsset(merged, merged.versionId ?? versionId);
        // Backfill favorites metadata (author, tags, stats, dates, .com/.red URL).
        setFavorites((prev) => {
          let changed = false;
          const next = prev.map((f) => {
            if (!favoriteAssetsMatch(f, merged)) return f;
            const mergedFav = mergeFavoriteFromLive(f, merged);
            if (mergedFav !== f) changed = true;
            return mergedFav;
          });
          if (!changed) return prev;
          writeFavorites(next);
          void persistStudio({ favorites: next });
          return next;
        });
        // Enrich matching installed rows with the same metadata for filters.
        setInstalledAssets((prev) => {
          let changed = false;
          const pathKey = item.path || merged.path || null;
          const next = prev.map((a) => {
            const match =
              (pathKey && a.path === pathKey) || favoriteAssetsMatch(a, merged);
            if (!match) return a;
            changed = true;
            const tags = assetTags(merged);
            return {
              ...a,
              creator: assetAuthor(merged) || a.creator || "",
              nsfw: merged.nsfw ?? a.nsfw,
              nsfwLevel: merged.nsfwLevel ?? a.nsfwLevel,
              civitaiUrl: civitaiModelPageUrl(merged) || a.civitaiUrl || null,
              tags: tags.length ? tags : a.tags,
              trainedWords: merged.trainedWords?.length ? merged.trainedWords : a.trainedWords,
              stats: assetStatsBlob(merged) || a.stats || null,
              baseModel: merged.baseModel || a.baseModel || null,
              publishedAt: merged.publishedAt || merged.createdAt || a.publishedAt || null,
              modelType: merged.modelType || a.modelType || a.kind,
              modelId: a.modelId ?? resolveCivitaiModelId(merged) ?? null,
            };
          });
          return changed ? next : prev;
        });
        setCivitaiDetail({
          model: merged,
          related,
          loading: false,
          localOnly: false,
        });
      } else {
        setCivitaiDetail({
          model: initial,
          related: item.related || [],
          loading: false,
          localOnly: Boolean(item.path) && civitaiId == null,
        });
      }
    } catch (e) {
      // Do not mark civitaiGone here — detail 404s are often id confusion (version as
      // model id) or mock/live catalog mismatch, not a confirmed missing install target.
      setCivitaiDetail({
        model: initial,
        related: [],
        loading: false,
        localOnly: Boolean(item.path),
        error: item?.name ? null : e.message,
      });
    } finally {
      setCivitaiDetailBusy(false);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    const onAuthRequired = () => {
      setAuthCta(AUTH_SIGN_IN_HINT);
      setShowLogin(true);
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
  }, []);

  useEffect(() => {
    if (tab !== "help" || !helpFocus) return undefined;
    const t = window.setTimeout(() => {
      const el = document.getElementById(helpFocus);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 40);
    return () => window.clearTimeout(t);
  }, [tab, helpFocus]);

  const refreshWorkerStats = async () => {
    if (!mock && !hasBrowserBearer() && authStatus?.authRequired) {
      setWorkerStats(null);
      return;
    }
    try {
      setWorkerStats(await api("/v1/worker/stats"));
    } catch {
      setWorkerStats(null);
    }
  };

  useEffect(() => {
    if (mock) return undefined;
    // Keep topbar Worker status fresh; poll faster while on the Worker tab.
    refreshWorkerStats();
    const ms = tab === "worker" ? 5000 : 20000;
    const id = setInterval(refreshWorkerStats, ms);
    return () => clearInterval(id);
  }, [tab, mock, studioToken, authStatus?.authRequired]);

  const workerControl = async (action) => {
    if (!["start", "stop"].includes(action)) return;
    setWorkerCtlBusy(true);
    setError("");
    setSavedMsg("");
    try {
      await api(`/v1/worker/${action}`, { method: "POST", body: "{}" });
      const st = await api("/v1/settings");
      setSettings(st);
      applyWorkerEndpoint(st.diffusionWorkerUrl || "");
      await refreshWorkerStats();
      const health = await api("/v1/health").catch(() => null);
      const healthNote = health ? ` · health diffusionWorker=${health.diffusionWorker}` : "";
      const note = {
        stop: `Worker stop requested${healthNote}`,
        start: `Worker start requested${healthNote}`,
      }[action];
      setSavedMsg(note);
    } catch (e) {
      setError(e.message);
    } finally {
      setWorkerCtlBusy(false);
    }
  };

  const persistModels = (
    nextAgent,
    nextImage,
    nextRouter = routerModel,
    nextVideo = videoModel,
  ) => {
    try {
      localStorage.setItem(
        MODELS_STORAGE_KEY,
        JSON.stringify({
          agentModel: nextAgent,
          imageModel: nextImage,
          routerModel: nextRouter,
          videoModel: nextVideo,
        }),
      );
    } catch {
      /* ignore */
    }
  };

  const persistRouterToApi = async (id) => {
    if (mock) return;
    try {
      const st = await api("/v1/settings", {
        method: "PUT",
        body: JSON.stringify({ routerModel: id }),
      });
      // API flattens SettingsPublic + persisted
      setSettings(st);
    } catch {
      /* offline / unauth — localStorage still holds the pick */
    }
  };

  const persistModelPins = async (patch) => {
    if (mock) return;
    try {
      const st = await api("/v1/settings", {
        method: "PUT",
        body: JSON.stringify(patch),
      });
      setSettings(st);
    } catch {
      /* localStorage still holds the pick */
    }
  };

  const persistStudio = async (patch) => {
    if (mock) return;
    try {
      await api("/v1/studio", {
        method: "PUT",
        body: JSON.stringify(patch),
      });
    } catch {
      /* local state still applies */
    }
  };

  const applyStudioFromSettings = (st) => {
    const s = st?.studio;
    if (!s || typeof s !== "object") return;
    if (Array.isArray(s.favorites)) {
      setFavorites(s.favorites);
      writeFavorites(s.favorites);
    }
    if (Array.isArray(s.pinnedLoras)) {
      setSession((prev) => ({
        ...prev,
        pinnedLoras: s.pinnedLoras.filter(isPinnableAsset),
      }));
    }
    if (s.generateBackend === "local" || s.generateBackend === "cloud") {
      setGenerateBackend(s.generateBackend);
      persistGenerateBackend(s.generateBackend);
    }
    if (typeof s.videoModel === "string" && s.videoModel.trim()) {
      const video = s.videoModel.trim();
      setVideoModel(video);
      // Only the video pin. agent/image/router in this render can be older
      // than the settings response that started the refresh.
      try {
        const raw = localStorage.getItem(MODELS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        if (parsed && typeof parsed === "object") {
          localStorage.setItem(
            MODELS_STORAGE_KEY,
            JSON.stringify({ ...parsed, videoModel: video }),
          );
        }
      } catch {
        /* ignore */
      }
    }
    if (s.automationMode === "plan" || s.automationMode === "auto" || s.automationMode === "yolo") {
      setAutomationMode(s.automationMode);
      try {
        localStorage.setItem(AUTOMATION_STORAGE_KEY, s.automationMode);
      } catch {
        /* ignore */
      }
    }
  };

  const setMode = (mode) => {
    if (!AUTOMATION_MODES.includes(mode)) return;
    setAutomationMode(mode);
    try {
      localStorage.setItem(AUTOMATION_STORAGE_KEY, mode);
    } catch {
      /* ignore */
    }
    void persistStudio({ automationMode: mode });
  };

  const changeAgentModel = (id) => {
    // Placeholder Auto chip must not clobber a persisted id before catalog loads.
    if (!modelsCatalogReady && id === AUTO_AGENT.id) return;
    setAgentModel(id);
    persistModels(id, imageModel, routerModel, videoModel);
    void persistModelPins({ chatModel: id });
  };

  const changeImageModel = (id) => {
    if (!modelsCatalogReady && id === AUTO_IMAGE.id) return;
    setImageModel(id);
    persistModels(agentModel, id, routerModel, videoModel);
    void persistModelPins({ imageModel: id });
  };

  const changeVideoModel = (id) => {
    if (!modelsCatalogReady && id === AUTO_VIDEO.id) return;
    setVideoModel(id);
    persistModels(agentModel, imageModel, routerModel, id);
    void persistStudio({ videoModel: id });
  };

  const changeRouterModel = (id) => {
    if (!modelsCatalogReady && id === AUTO_ROUTER.id) return;
    setRouterModel(id);
    persistModels(agentModel, imageModel, id, videoModel);
    void persistRouterToApi(id);
  };

  const composedWorkerUrl = () =>
    useWorkerUrlOverride
      ? workerUrlOverride.trim()
      : composeWorkerUrl(workerHost, workerPort);
  // Prefer persisted URL so default placeholders do not fake a configured worker.
  const hasWorker = () => Boolean(settings?.diffusionWorkerUrl);
  const workerReachable = Boolean(workerStats?.reachable);
  const localBackendOk = hasWorker() && workerReachable;
  const localBackendReason = !hasWorker()
    ? "Set a worker URL on the Worker tab first"
    : !workerReachable
      ? "Worker URL set but unreachable"
      : "";
  const changeGenerateBackend = (next) => {
    if (next === "local" && !localBackendOk) return;
    setGenerateBackend(next);
    persistGenerateBackend(next);
    void persistStudio({ generateBackend: next });
    if (menuOpen === "gen-bundle") setMenuOpen(null);
  };
  const canAutoInstall = () => Boolean(settings?.civitaiConfigured && hasWorker());

  const refreshLocalBases = () => refreshInstalledAssets({ quiet: true });

  useEffect(() => {
    if (generateBackend !== "local" && !hasWorker()) return undefined;
    refreshLocalBases();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generateBackend, settings?.diffusionWorkerUrl, workerStats?.reachable]);

  const setComposerBaseModel = async (path) => {
    if (!path?.trim()) return;
    setLocalBaseBusy(true);
    setError("");
    try {
      const match = localCheckpoints.find((c) => c.path === path);
      const res = await api("/v1/worker/base-model", {
        method: "PUT",
        body: JSON.stringify({
          model: path.trim(),
          baseModel: match?.baseModel || undefined,
        }),
      });
      const next = res?.model || path;
      setLocalBaseModel(next);
      setActiveBasePath(next);
      if (typeof res?.baseModel === "string") setLocalBaseFamily(res.baseModel);
      setSavedMsg(`Active base set to ${next}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setLocalBaseBusy(false);
    }
  };

  const applyWorkerEndpoint = (url) => {
    const ep = parseWorkerEndpoint(url || "");
    setWorkerHost(ep.host);
    setWorkerPort(ep.port);
    setWorkerUrlOverride(ep.advancedUrl);
    setUseWorkerUrlOverride(ep.useAdvanced);
  };

  const generateApiToken = async () => {
    setTokenBusy(true);
    setError("");
    setSavedMsg("");
    setTokenCopyMsg("");
    try {
      const res = await api("/v1/auth/token", { method: "POST", body: "{}" });
      const tok = res?.token || "";
      if (!tok) throw new Error("API returned no token");
      setGeneratedToken(tok);
      setStudioToken(tok);
      localStorage.setItem("freya.apiToken", tok);
      await refresh();
      flashSave(
        "token",
        res.note ||
          (res.rotated
            ? "Machine API token rotated — copy it now."
            : "Machine API token created — copy it now."),
      );
    } catch (e) {
      setError(
        e.message === "Unauthorized" || /401|Unauthorized/i.test(e.message || "")
          ? "Sign in first, then generate a machine API token."
          : e.message,
      );
    } finally {
      setTokenBusy(false);
    }
  };

  const copyGeneratedToken = async () => {
    if (!generatedToken) return;
    try {
      await navigator.clipboard.writeText(generatedToken);
      setTokenCopyMsg("Copied");
    } catch {
      setTokenCopyMsg("Select and copy manually");
    }
  };

  /** Prefer freshly generated token, else browser-saved machine token. */
  const effectiveMachineToken = () =>
    (generatedToken || studioToken || "").trim();

  const linuxWorkerSetupCmd = () =>
    buildLinuxWorkerSetupCmd({
      origin: studioOrigin(),
      token: effectiveMachineToken(),
      apiUrl: studioOrigin(),
    });

  const windowsWorkerSetupCmd = () =>
    buildWindowsWorkerSetupCmd({
      origin: studioOrigin(),
      token: effectiveMachineToken(),
      apiUrl: studioOrigin(),
    });

  const linuxWorkerUpdateCmd = () =>
    buildLinuxWorkerUpdateCmd({ origin: studioOrigin() });

  const copyWorkerSetupCmd = async (which) => {
    const text = which === "windows" ? windowsWorkerSetupCmd() : linuxWorkerSetupCmd();
    try {
      await navigator.clipboard.writeText(text);
      setSetupCmdCopyMsg(which === "windows" ? "Windows copied" : "Linux copied");
    } catch {
      setSetupCmdCopyMsg("Select and copy manually");
    }
  };

  const copyWorkerUpdateCmd = async () => {
    try {
      await navigator.clipboard.writeText(linuxWorkerUpdateCmd());
      setSetupCmdCopyMsg("Update command copied");
    } catch {
      setSetupCmdCopyMsg("Select and copy manually");
    }
  };

  const applyLocalWorkerDefaults = () => {
    setUseWorkerUrlOverride(false);
    setWorkerUrlOverride("");
    setWorkerHost(DEFAULT_WORKER_HOST);
    setWorkerPort(DEFAULT_WORKER_PORT);
    setSavedMsg(
      `Local worker endpoint set to http://${DEFAULT_WORKER_HOST}:${DEFAULT_WORKER_PORT} — Save worker to apply.`,
    );
  };

  const persistStudioTokenLocal = () => {
    if (studioToken.trim()) {
      localStorage.setItem("freya.apiToken", studioToken.trim());
    } else {
      localStorage.removeItem("freya.apiToken");
    }
  };

  /** Persist machine API token in this browser and reload catalogs. */
  const applyStudioToken = async () => {
    persistStudioTokenLocal();
    setError("");
    setSavedMsg("");
    setSaveFlash(null);
    try {
      await refresh();
      flashSave(
        "token",
        studioToken.trim() ? "Machine token saved in this browser." : "Machine token cleared.",
      );
    } catch (e) {
      setError(e.message);
    }
  };

  const saveWorkerEndpoint = async () => {
    setBusy(true);
    setError("");
    setSavedMsg("");
    setSaveFlash(null);
    try {
      persistStudioTokenLocal();
      const st = await api("/v1/settings", {
        method: "PUT",
        body: JSON.stringify({ diffusionWorkerUrl: composedWorkerUrl() }),
      });
      setSettings(st);
      applyWorkerEndpoint(st.diffusionWorkerUrl || "");
      await refreshWorkerStats();
      flashSave(
        "worker",
        mock
          ? "Worker endpoint saved (mock)."
          : `Worker endpoint saved: ${st.diffusionWorkerUrl || "(cleared — OpenRouter only)"}.`,
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const canCloudGenerate = () => Boolean(settings?.openRouterConfigured);

  const pinnedCivitaiModelId = (l) => {
    const fromField = positiveId(l.modelId ?? l.civitaiModelId);
    if (fromField != null) return fromField;
    if (l.id != null && /^\d+$/.test(String(l.id))) return Number(l.id);
    return undefined;
  };

  const pinnedPayload = () =>
    (session.pinnedLoras || [])
      .filter((l) => isPinnableAsset(l))
      .map((l) => ({
        name: l.path
          ? String(l.path).split("/").pop().replace(/\.safetensors$/i, "")
          : l.name,
        scale: l.scale ?? 1.0,
        path: l.path || undefined,
        baseModel: l.baseModel || undefined,
        versionId: positiveId(l.versionId) ?? undefined,
        modelId: pinnedCivitaiModelId(l),
      }));

  const isPinned = (item) =>
    (session.pinnedLoras || []).some(
      (p) => isPinnableAsset(p) && loraKey(p) === loraKey(item),
    );

  const pinLora = (item, extra = {}) => {
    if (!isPinnableAsset(item)) {
      setError(
        `“${item?.name || "Asset"}” is a checkpoint/base — set it as active base on Worker (or ask the agent), not as a session pin.`,
      );
      return;
    }
    setSession((prev) => {
      if ((prev.pinnedLoras || []).some((p) => loraKey(p) === loraKey(item))) return prev;
      const next = {
        id: item.id,
        name: item.name,
        modelType: item.modelType || item.kind || "LORA",
        downloadUrl: item.downloadUrl,
        triggerWord: item.triggerWord || null,
        baseModel: item.baseModel || null,
        path: extra.path || item.path || null,
        versionId: item.versionId || null,
        scale: loraScaleDefault(item, extra),
      };
      const baseHint = item.baseModel
        ? ` Needs base family “${item.baseModel}” on the local worker (Worker → active base / install checkpoint).`
        : "";
      const pinnedLoras = [...(prev.pinnedLoras || []).filter(isPinnableAsset), next];
      void persistStudio({ pinnedLoras });
      return {
        ...prev,
        pinnedLoras,
        sessionNote: item.triggerWord
          ? `Pinned “${item.name}”. Trigger word “${item.triggerWord}” is optional — Freya keeps your prompt as you wrote it.${baseHint}`
          : `Pinned “${item.name}” for this session. Your prompt stays as you wrote it.${baseHint}`,
      };
    });
  };

  const setPinScale = (item, scale) => {
    const n = Number(scale);
    if (Number.isNaN(n) || n < 0 || n > 2) return;
    setSession((prev) => {
      const pinnedLoras = (prev.pinnedLoras || []).map((p) =>
        loraKey(p) === loraKey(item) ? { ...p, scale: n } : p,
      );
      void persistStudio({ pinnedLoras });
      return { ...prev, pinnedLoras };
    });
  };

  const unpinLora = (item) => {
    setSession((prev) => {
      const pinnedLoras = (prev.pinnedLoras || []).filter((p) => loraKey(p) !== loraKey(item));
      void persistStudio({ pinnedLoras });
      return { ...prev, pinnedLoras };
    });
  };

  const pushTurn = (text, artifactIds = []) => {
    const at = new Date().toISOString();
    setSession((prev) => {
      const next = {
        ...prev,
        goal: prev.goal || text,
        turns: [{ prompt: text, at, artifactIds }, ...(prev.turns || [])].slice(0, 12),
        messages: [
          ...(prev.messages || []),
          { role: "user", content: text, at },
          ...(artifactIds?.length
            ? [
                {
                  role: "assistant",
                  content: `Generated ${artifactIds.length} image${artifactIds.length === 1 ? "" : "s"}.`,
                  at,
                  artifactIds,
                },
              ]
            : []),
        ].slice(-40),
      };
      return withSessionSubjectSummary(next, text);
    });
  };

  const appendMessages = (...msgs) => {
    setSession((prev) => ({
      ...prev,
      messages: [...(prev.messages || []), ...msgs].slice(-40),
    }));
  };

  const applyChatResponse = (data, userText) => {
    const actions = Array.isArray(data.actions) ? data.actions : [];
    const artifacts = Array.isArray(data.artifacts)
      ? data.artifacts.filter((a) => a && (a.artifactId || a.url))
      : [];
    const artifactIds = artifacts.map((a) => a.artifactId).filter(Boolean);
    const ideasNext = Array.isArray(data.ideas) ? data.ideas : [];
    const query = data.civitaiQuery || "";
    const sourceCards = cardsFromChatPayload(data);
    const presented = presentLookup(sourceCards, installedAssets, query || "");
    const lorasNext = [...presented.existing, ...presented.fresh];

    if (ideasNext.length) setIdeas(ideasNext);
    if (lorasNext.length) {
      const fromSearch = sourceCards.some((c) => c.fromChatSearch);
      // Search payload keeps version ids so installed rows can match them.
      // A worker listing is stored only after that lookup filter.
      setSuggestedLoras(fromSearch ? sourceCards : lorasNext);
      // Lookups render on Agent. A turn that also made images stays put.
      if (!artifacts.length) {
        setAgentFocus("suggestions");
        setTab("agent");
      }
    }
    if (settings?.civitaiConfigured) {
      const bare = presented.existing.filter(
        (a) => a?.path && !a.thumbnailUrl && (a.versionId != null || a.modelId != null),
      );
      if (bare.length) scheduleEnrichInstalledThumbs(bare);
    }
    if (query) {
      setCivitaiQuery(query);
      setCivitaiQ(query);
      setSearchQueryLocal(query);
    }

    if (artifacts.length) {
      setBatchResults(artifacts.length > 1 ? artifacts : []);
      setResult(artifacts[0]);
      setModelBrief(artifacts[0]?.enhancedPrompt || "");
    }

    const proposed = actions.filter((a) => a.status === "proposed");
    if (data.pendingConfirmation && proposed.length) {
      setPendingPlan({
        status: automationMode === "plan" ? "plan" : "auto",
        goal: userText,
        actions: proposed,
        batchPrompts: proposed
          .filter((a) => a.type === "generate_image" || a.type === "run_session")
          .map((a) => a.args?.prompt || a.args?.goal)
          .filter(Boolean),
        pendingInstalls: proposed
          .filter((a) => a.type === "install_asset")
          .map((a) => ({
            name: a.args?.name,
            downloadUrl: a.args?.downloadUrl,
            destPath: a.args?.destPath,
          })),
        steps: proposed.map((a) => ({
          kind: a.type,
          note: a.args?.prompt || a.args?.query || a.args?.goal || a.type,
        })),
        civitaiQuery: query,
        sessionNote: data.reply || "",
      });
    } else {
      setPendingPlan(null);
    }

    if (data.question) {
      setPendingQuestion({
        kind: data.question.kind || "tool",
        text: data.question.text || "Freya needs a decision before continuing.",
        choices: data.question.choices || [
          { id: "confirm", label: "Confirm & run", value: "confirm" },
          { id: "skip", label: "Skip tools", value: "skip" },
        ],
      });
    } else if (!data.pendingConfirmation) {
      setPendingQuestion(null);
    }

    const toolLines = actions
      .filter((a) => a.status === "executed" || a.status === "error" || a.status === "proposed")
      .map((a) => {
        if (a.status === "proposed") return `Proposed: ${a.type}`;
        if (a.status === "error") return `${a.type} failed: ${a.error || "error"}`;
        if (a.type === "generate_image") return `Generated image`;
        if (a.type === "run_session")
          return `Generated ${(a.result?.results || []).length || "a"} variation(s)`;
        if (a.type === "search_civitai") {
          const searchedType = a.result?.type || a.args?.type;
          const typeLabel = searchedType ? `${searchedType} ` : "";
          return `Searched Civitai ${typeLabel}for “${a.result?.query || a.args?.query || "…"}”`;
        }
        if (a.type === "suggest_ideas")
          return `Suggested ${(a.result?.ideas || []).length || "some"} ideas`;
        if (a.type === "install_asset") {
          // Queued downloads are signaled by the Downloads label color cycle — no status line.
          if (a.result?.jobId) return null;
          return `Installed “${a.args?.name || "asset"}”`;
        }
        if (a.type === "worker_status")
          return `Worker ${
            a.result?.reachable
              ? "reachable"
              : a.result?.workerConfigured
                ? "unreachable"
                : "not configured"
          }`;
        if (a.type === "list_checkpoints")
          return `Listed ${(a.result?.checkpoints || []).length || 0} checkpoint(s)`;
        if (a.type === "get_base_model")
          return `Active base: ${a.result?.model || "—"}${
            a.result?.baseModel ? ` (${a.result.baseModel})` : ""
          }`;
        if (a.type === "set_base_model")
          return `Set active base to ${a.result?.model || a.args?.model || "—"}`;
        if (a.type === "generate_video") return `Generated ${a.result?.modality || "video"}`;
        if (a.type === "civitai_images")
          return `Community images: ${a.result?.count ?? (a.result?.items || []).length ?? 0}`;
        if (a.type === "gallery_list")
          return `Gallery: ${(a.result?.items || []).length || 0} item(s)`;
        if (a.type === "gallery_get") return `Gallery item ${a.result?.id || a.args?.id || "—"}`;
        if (a.type === "list_styles")
          return `Listed ${(a.result?.items || []).length || 0} style(s)`;
        if (a.type === "apply_style")
          return `Style ${a.result?.displayName || a.args?.styleRef || "—"}`;
        if (a.type === "list_models") return `Listed models`;
        if (a.type === "get_settings") return `Read settings`;
        if (a.type === "get_route_defaults") return `Route defaults`;
        if (a.type === "set_chat_models")
          return `Saved models (image=${a.result?.imageModel || a.args?.imageModel || "—"})`;
        if (a.type === "openrouter_metrics") return `OpenRouter metrics`;
        return `${a.type}: ${a.status}`;
      })
      .filter(Boolean);
    if (toolLines.length) setSessionLog(toolLines);

    for (const a of actions) {
      if (a.status !== "executed") continue;
      if (
        (a.type === "favorite_asset" || a.type === "unfavorite_asset" || a.type === "list_favorites") &&
        Array.isArray(a.result?.favorites)
      ) {
        setFavorites(a.result.favorites);
        writeFavorites(a.result.favorites);
      }
      if (
        (a.type === "pin_lora" || a.type === "unpin_lora" || a.type === "list_pins") &&
        Array.isArray(a.result?.pinnedLoras)
      ) {
        const pins = a.result.pinnedLoras.filter(isPinnableAsset);
        setSession((prev) => ({ ...prev, pinnedLoras: pins }));
        // Keep studio prefs in sync so the next generate's pinnedPayload sees the pin.
        if (a.type === "pin_lora" || a.type === "unpin_lora") {
          void persistStudio({ pinnedLoras: pins });
        }
      }
      if (a.type === "set_generate_backend" && (a.result?.backend === "local" || a.result?.backend === "cloud")) {
        setGenerateBackend(a.result.backend);
        persistGenerateBackend(a.result.backend);
      }
      if (
        a.type === "set_automation_mode" &&
        ["plan", "auto", "yolo"].includes(a.result?.automationMode)
      ) {
        setAutomationMode(a.result.automationMode);
        try {
          localStorage.setItem(AUTOMATION_STORAGE_KEY, a.result.automationMode);
        } catch {
          /* ignore */
        }
      }
      if (a.type === "set_chat_models") {
        const chat = a.result?.chatModel;
        const image = a.result?.imageModel;
        const routerM = a.result?.routerModel;
        const video = a.result?.studio?.videoModel;
        if (typeof chat === "string" && chat) setAgentModel(chat);
        if (typeof image === "string" && image) setImageModel(image);
        if (typeof routerM === "string" && routerM) setRouterModel(routerM);
        if (typeof video === "string" && video) setVideoModel(video);
        persistModels(chat || agentModel, image || imageModel, routerM || routerModel, video || videoModel);
        setSettings((prev) => ({ ...(prev || {}), ...a.result }));
      }
      if (a.type === "set_privacy" || a.type === "set_alignment" || a.type === "set_cost_tier") {
        applyPrivacyAlignmentFromSettings(a.result);
        setSettings((prev) => ({ ...(prev || {}), ...a.result }));
      }
      if (a.type === "set_base_model" && a.result?.model) {
        setActiveBasePath(a.result.model);
        setLocalBaseModel(a.result.model);
        if (typeof a.result.baseModel === "string") setLocalBaseFamily(a.result.baseModel);
      }
      if (a.type === "delete_installed") {
        void refreshInstalledAssets({ quiet: true });
      }
      if (a.type === "install_asset") {
        if (a.result?.jobId) void refreshDownloadJobs();
        else if (a.status === "executed") void refreshInstalledAssets({ quiet: true });
      }
      if (a.type === "gallery_delete" && a.result?.id) {
        const id = a.result.id;
        setGallery((prev) => prev.filter((g) => g.id !== id && g.artifactId !== id));
        setBatchResults((prev) => prev.filter((r) => r.artifactId !== id));
        setResult((prev) => (prev?.artifactId === id ? null : prev));
      }
    }

    const zdrErr = actions.find(
      (a) =>
        a.status === "error" &&
        (a.type === "generate_image" || a.type === "generate_video") &&
        /zdr|zero data retention|data-policy|data policy|no endpoints matching/i.test(
          String(a.error || ""),
        ),
    );
    if (zdrErr?.error) {
      setError(
        `${zdrErr.error} — Freya Settings → Privacy (Zero Data Retention), or https://openrouter.ai/settings/privacy`,
      );
    }

    const route = data.route || null;
    const routeContext = data.routeContext || null;
    const resolvedModels = data.resolvedModels || null;
    const genBackend =
      artifacts.find((a) => a?.backend)?.backend ||
      actions.find(
        (a) =>
          (a.type === "generate_image" || a.type === "generate_video") &&
          a.status === "executed" &&
          a.result?.backend,
      )?.result?.backend ||
      null;
    const at = new Date().toISOString();
    appendMessages({
      role: "assistant",
      content: data.reply || (artifacts.length ? "Done." : "…"),
      at,
      actions,
      artifactIds,
      ideas: ideasNext,
      loras: lorasNext,
      civitaiQuery: query || null,
      route,
      routeContext,
      resolvedModels,
      genBackend: genBackend || routeContext?.backend || null,
    });

    const nextDraft =
      data.draft && typeof data.draft === "object"
        ? normalizeDraft(data.draft)
        : null;

    if (artifactIds.length) {
      setSession((prev) =>
        withSessionSubjectSummary(
          {
            ...prev,
            goal: prev.goal || userText,
            draft: nextDraft || prev.draft || emptyDraft(),
            turns: [
              { prompt: userText, at, artifactIds },
              ...(prev.turns || []),
            ].slice(0, 12),
          },
          userText,
        ),
      );
    } else {
      setSession((prev) =>
        withSessionSubjectSummary(
          {
            ...prev,
            draft: nextDraft || prev.draft || emptyDraft(),
          },
          userText,
        ),
      );
    }

    if (
      actions.some((a) =>
        ["set_generation_meta", "recommend_generation_meta", "get_generation_meta", "generate_image", "generate_video", "run_session"].includes(
          a.type,
        ),
      )
    ) {
      void refreshGenMeta();
    }

    return artifacts;
  };

  const chatBody = (message, extra = {}) => {
    const body = {
      message,
      automationMode,
      backend: generateBackend === "local" ? "local" : "openrouter",
      messages: (session.messages || []).slice(-8).map((m) => ({
        role: m.role,
        content: m.content,
      })),
      session: {
        goal: session.goal || message,
        pinnedLoras: session.pinnedLoras,
        recentPrompts: (session.turns || []).slice(0, 5).map((t) => t.prompt),
        draft: session.draft || emptyDraft(),
      },
      loras: pinnedPayload(),
      toolContext: priorToolContext(session),
      ...extra,
    };
    body.videoModel = videoModel || AUTO_VIDEO.id;
    if (agentModel && agentModel !== AUTO_AGENT.id) body.model = agentModel;
    if (
      generateBackend !== "local" &&
      imageModel &&
      imageModel !== AUTO_IMAGE.id
    ) {
      body.imageModel = imageModel;
    }
    return body;
  };

  const isAbortError = (err) =>
    err?.name === "AbortError" || /aborted|abort/i.test(String(err?.message || ""));

  /** Abort the in-flight composer chat turn (Stop). Ignores late responses via signal. */
  const stopChat = () => {
    const ac = chatAbortRef.current;
    if (!ac) return;
    ac.abort();
  };

  /** Primary composer action — send a chat message; tools run per Plan/Auto/YOLO.
   *  Returns true only when the turn applied a response (callers must not treat Stop as success). */
  const submitChat = async (overrideText, extra = {}) => {
    await flushGenMeta();
    const text = (overrideText ?? prompt).trim();
    if (!text && !extra.confirm) return false;
    if (chatAbortRef.current) return false;
    if (generateBackend === "local" && !localBackendOk) {
      setError(localBackendReason || "Local worker unavailable");
      return false;
    }
    const sessionId = activeIdRef.current;
    const userText = text || session.goal || examplePrompt;
    const ac = new AbortController();
    chatAbortRef.current = ac;
    setBusy(true);
    setChatStatus("Thinking");
    setError("");
    setSavedMsg("");
    try {
      if (!extra.confirm) {
        const at = new Date().toISOString();
        appendMessages({ role: "user", content: userText, at });
        setSession((prev) =>
          withSessionSubjectSummary({ ...prev, goal: prev.goal || userText }, userText),
        );
        setPrompt("");
      }
      const data = await postChat(
        chatBody(userText, extra),
        (status) => {
          if (ac.signal.aborted) return;
          if (activeIdRef.current === sessionId) setChatStatus(status);
        },
        { signal: ac.signal },
      );
      if (ac.signal.aborted || activeIdRef.current !== sessionId) return false;
      applyChatResponse(data, userText);
      try {
        const g = await api("/v1/gallery");
        if (!ac.signal.aborted && activeIdRef.current === sessionId) {
          setGallery(g.items || []);
        }
      } catch {
        /* gallery refresh is best-effort after a successful turn */
      }
      // Confirm callers must not clear pendingPlan / toast on a different session.
      return activeIdRef.current === sessionId && !ac.signal.aborted;
    } catch (e) {
      if (ac.signal.aborted || isAbortError(e)) {
        if (activeIdRef.current === sessionId) {
          setError("");
          setSavedMsg("Stopped");
          if (saveFlashTimerRef.current) clearTimeout(saveFlashTimerRef.current);
          saveFlashTimerRef.current = setTimeout(() => {
            setSavedMsg((prev) => (prev === "Stopped" ? "" : prev));
          }, 1600);
        }
        return false;
      }
      if (activeIdRef.current === sessionId) setError(e.message);
      return false;
    } finally {
      // Only the owning turn clears UI. If session switch aborted us and a newer
      // turn already owns chatAbortRef, leave its busy/Stop state alone.
      if (chatAbortRef.current === ac) {
        chatAbortRef.current = null;
        setChatStatus("");
        setBusy(false);
      }
    }
  };

  /** Same generate path as asking in chat — uses the turn's prompt, not a retype. */
  const runGenerateOffer = async (offer) => {
    if (!offer?.prompt) return;
    const type = offer.type || "generate_image";
    const action =
      type === "run_session"
        ? { type, args: { goal: offer.prompt } }
        : type === "generate_video"
          ? { type, args: { prompt: offer.prompt, modality: offer.modality || "video" } }
          : { type: "generate_image", args: { prompt: offer.prompt, batch: false } };
    await submitChat(offer.prompt, { confirm: true, actions: [action] });
  };

  const runBody = (nlPrompt) => {
    const loras = pinnedPayload();
    const lower = String(nlPrompt || "").toLowerCase();
    const looksGif =
      /\bgif\b/.test(lower) || lower.includes("animated gif") || lower.includes("looping animation");
    const looksVideo =
      !looksGif &&
      (lower.includes("video") ||
        lower.includes("t2v") ||
        lower.includes("text-to-video") ||
        lower.includes("mp4") ||
        lower.includes("animate "));
    const wantLocal = generateBackend === "local";
    const enhanceMode = genMetaRef.current?.enhance;
    const body = {
      prompt: nlPrompt,
      backend: wantLocal
        ? "local"
        : loras.length && hasWorker() && !looksGif && !looksVideo
          ? "local"
          : "openrouter",
      loras,
      automationMode,
    };
    if (enhanceMode === "off") body.enhance = "off";
    else if (enhanceMode && enhanceMode !== "auto") body.enhance = enhanceMode;
    if (looksGif) body.modality = "gif";
    if (looksVideo) body.modality = "video";
    if (looksGif || looksVideo) {
      if (!wantLocal && videoModel && videoModel !== AUTO_VIDEO.id) body.model = videoModel;
    } else if (!wantLocal && imageModel && imageModel !== AUTO_IMAGE.id) {
      body.model = imageModel;
    }
    const form = genMetaRef.current;
    if (form?.sampler) body.sampler = form.sampler;
    if (form?.cfg !== "" && form?.cfg != null) body.cfg = Number(form.cfg);
    if (form?.steps !== "" && form?.steps != null) body.steps = Number(form.steps);
    if (form?.clipSkip !== "" && form?.clipSkip != null) body.clipSkip = Number(form.clipSkip);
    if (form?.negativePrompt) body.negativePrompt = form.negativePrompt;
    if (form?.seed !== "" && form?.seed != null) body.seed = Number(form.seed);
    if (form?.size) body.size = form.size;
    if (form?.quantity) body.quantity = Number(form.quantity) || 1;
    return body;
  };

  const assistBody = (mode, message) => {
    const body = {
      mode,
      message,
      automationMode,
      session: {
        goal: session.goal || message,
        pinnedLoras: session.pinnedLoras,
        recentPrompts: (session.turns || []).slice(0, 5).map((t) => t.prompt),
      },
    };
    if (agentModel && agentModel !== AUTO_AGENT.id) body.model = agentModel;
    return body;
  };

  const runOne = async (nlPrompt) => {
    await flushGenMeta();
    const data = await api("/v1/run", {
      method: "POST",
      body: JSON.stringify(runBody(nlPrompt)),
    });
    return data;
  };

  const destPathForAsset = (item) => {
    const given = String(item?.destPath || "");
    if (given && !given.includes("..") && !given.startsWith("/") && !given.includes("\\")) {
      return given;
    }
    const safe = (item.name || "model").replace(/[^a-zA-Z0-9._-]+/g, "_");
    const ext = fileExtFromVariant(item);
    const t = (item.modelType || "").toLowerCase();
    if (t === "lora" || t === "locon" || t === "dora" || t === "lycoris" || t.includes("lora")) {
      return `loras/${safe}${ext}`;
    }
    if (t === "textualinversion") return `embeddings/${safe}${ext}`;
    if (t === "vae") return `vae/${safe}${ext}`;
    return `checkpoints/${safe}${ext}`;
  };

  /** Match card/detail selection to an installed worker asset (path preferred). */
  const findInstalledForItem = (item) => {
    if (!item || !installedAssets.length) return null;
    const dest = destPathForAsset(item);
    const byDest = installedAssets.find((a) => a?.path && a.path === dest);
    if (byDest) return byDest;
    if (item.path) {
      const byPath = installedAssets.find((a) => a?.path && a.path === item.path);
      if (byPath) return byPath;
    }
    if (item.versionId != null && item.versionId !== "") {
      const byVer = installedAssets.find(
        (a) => a?.versionId != null && String(a.versionId) === String(item.versionId),
      );
      if (byVer) return byVer;
    }
    return null;
  };

  const activeJobForItem = (item) => {
    if (!item || !downloadJobs.length) return null;
    const dest = destPathForAsset(item);
    return (
      downloadJobs.find((j) => {
        const st = String(j?.status || "").toLowerCase();
        if (!["queued", "downloading"].includes(st)) return false;
        const jp = j?.destPath || j?.path || "";
        return jp === dest || (item.path && jp === item.path);
      }) || null
    );
  };

  const formatBytes = (n) => {
    if (n == null || Number.isNaN(Number(n))) return "";
    const v = Number(n);
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
    return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const refreshDownloadJobs = async () => {
    if (!hasWorker()) {
      if (downloadJobsFingerprintRef.current !== "") {
        downloadJobsFingerprintRef.current = "";
        setDownloadJobs([]);
      }
      return [];
    }
    try {
      const data = await api("/v1/civitai/jobs");
      const jobs = Array.isArray(data?.data) ? data.data : [];
      const fp = downloadJobsFingerprint(jobs);
      if (fp !== downloadJobsFingerprintRef.current) {
        downloadJobsFingerprintRef.current = fp;
        setDownloadJobs(jobs);
      }
      return jobs;
    } catch {
      return downloadJobs;
    }
  };

  const refreshInstalledAssets = async ({ quiet = false } = {}) => {
    if (!hasWorker()) {
      if (installedFingerprintRef.current !== "") {
        installedFingerprintRef.current = "";
        setInstalledAssets([]);
      }
      if (localCheckpointsFpRef.current !== "") {
        localCheckpointsFpRef.current = "";
        setLocalCheckpoints([]);
      }
      setActiveBasePath("");
      setLocalBaseModel("");
      setLocalBaseFamily("");
      return;
    }
    if (!quiet) setInstalledBusy(true);
    try {
      const [loras, cps, embeddings, vaes, base] = await Promise.all([
        api("/v1/worker/loras"),
        api("/v1/worker/checkpoints"),
        api("/v1/worker/embeddings"),
        api("/v1/worker/vae"),
        api("/v1/worker/base-model"),
      ]);
      const list = [
        ...(Array.isArray(loras?.data) ? loras.data : []),
        ...(Array.isArray(cps?.data) ? cps.data : []),
        ...(Array.isArray(embeddings?.data) ? embeddings.data : []),
        ...(Array.isArray(vaes?.data) ? vaes.data : []),
      ].map((a) => {
        const thumb = pickCivitaiThumb(
          { ...a, modelId: a.modelId ?? null, versionId: a.versionId ?? null },
          favorites,
        );
        return thumb ? { ...a, thumbnailUrl: thumb } : a;
      });
      const fp = installedListFingerprint(list);
      if (fp !== installedFingerprintRef.current) {
        installedFingerprintRef.current = fp;
        setInstalledAssets(list);
      }
      const cpList = Array.isArray(cps?.data) ? cps.data : [];
      const cpFp = installedListFingerprint(cpList);
      if (cpFp !== localCheckpointsFpRef.current) {
        localCheckpointsFpRef.current = cpFp;
        setLocalCheckpoints(cpList);
      }
      const baseModelPath = typeof base?.model === "string" ? base.model : "";
      const baseFamily = typeof base?.baseModel === "string" ? base.baseModel : "";
      setActiveBasePath(baseModelPath);
      setLocalBaseFamily(baseFamily);
      setLocalBaseModel(baseModelPath);
      // Older sidecars often lack thumbnailUrl — resolve via Civitai when possible.
      if (settings?.civitaiConfigured) {
        scheduleEnrichInstalledThumbs(list);
      }
    } catch (e) {
      if (!quiet) setError(e.message || "Failed to load installed assets");
    } finally {
      if (!quiet) setInstalledBusy(false);
    }
  };

  /** Debounced thumb enrich — skip paths already attempted this session. */
  const scheduleEnrichInstalledThumbs = (list) => {
    if (enrichTimerRef.current) clearTimeout(enrichTimerRef.current);
    enrichTimerRef.current = setTimeout(() => {
      enrichTimerRef.current = null;
      void enrichInstalledThumbs(list);
    }, 400);
  };

  /** One in-flight Freya proxy GET per path — detail modal + enrich share the same promise. */
  const fetchCivitaiJson = (path) => {
    const flights = civitaiJsonFlightRef.current;
    const existing = flights.get(path);
    if (existing) return existing;
    const pending = api(path).finally(() => {
      if (flights.get(path) === pending) flights.delete(path);
    });
    flights.set(path, pending);
    return pending;
  };

  /** Fill missing Installed thumbs + filter metadata from Civitai model / model-versions. */
  const enrichInstalledThumbs = async (list) => {
    const need = (list || []).filter((a) => {
      if (!a?.path) return false;
      if (enrichAttemptedRef.current.has(a.path)) return false;
      if (!(a.versionId != null || (a.modelId != null && a.modelId !== ""))) return false;
      // Also hydrate when a thumb exists but author/tags/type/base/stats are missing.
      return !a.thumbnailUrl || libraryMetaIncomplete(a);
    });
    if (!need.length) return;
    for (const a of need) enrichAttemptedRef.current.add(a.path);
    // Keep UI fan-out low; freya-api also caps outbound Civitai concurrency.
    const concurrency = Math.min(2, need.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < need.length) {
        const asset = need[cursor++];
        try {
          let data;
          if (asset.modelId != null && asset.modelId !== "") {
            data = await fetchCivitaiJson(`/v1/civitai/models/${asset.modelId}`);
          } else {
            data = await fetchCivitaiJson(`/v1/civitai/model-versions/${asset.versionId}`);
          }
          const model = data?.model || data;
          if (!model) continue;
          const thumb = model?.thumbnailUrl || model?.imageUrls?.[0] || null;
          const resolvedModelId = model?.id ?? model?.modelId ?? asset.modelId ?? null;
          if (thumb) {
            rememberCivitaiThumb(
              {
                modelId: resolvedModelId,
                versionId: asset.versionId ?? model?.versionId,
              },
              thumb,
            );
          }
          const applyThumb = (a) =>
            a?.path === asset.path
              ? {
                  ...a,
                  thumbnailUrl: a.thumbnailUrl || thumb || a.thumbnailUrl,
                  modelId: a.modelId ?? resolvedModelId,
                  imageUrls: a.imageUrls?.length ? a.imageUrls : model?.imageUrls,
                  creator: a.creator || assetAuthor(model) || "",
                  baseModel: a.baseModel || model?.baseModel || null,
                  nsfw: a.nsfw ?? model?.nsfw,
                  nsfwLevel: a.nsfwLevel ?? model?.nsfwLevel,
                  civitaiUrl: a.civitaiUrl || civitaiModelPageUrl(model) || null,
                  tags: assetTags(a).length ? a.tags : assetTags(model),
                  trainedWords: a.trainedWords?.length ? a.trainedWords : model?.trainedWords,
                  stats: a.stats || assetStatsBlob(model) || null,
                  publishedAt:
                    a.publishedAt || model?.publishedAt || model?.createdAt || null,
                  modelType: a.modelType || model?.modelType || a.kind,
                }
              : a;
          setInstalledAssets((prev) => {
            const next = prev.map(applyThumb);
            installedFingerprintRef.current = installedListFingerprint(next);
            return next;
          });
          setSuggestedLoras((prev) => prev.map(applyThumb));
          setSession((prev) => ({
            ...prev,
            messages: (prev.messages || []).map((m) =>
              Array.isArray(m.loras) ? { ...m, loras: m.loras.map(applyThumb) } : m,
            ),
          }));
        } catch {
          /* ignore per-asset resolve failures — do not mark gone from enrich 404s */
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  };

  /** Preload Favorites author/tags/type/base/stats so filters work without opening detail. */
  const enrichFavoritesMeta = async (list) => {
    const need = (list || []).filter((f) => {
      if (!f || f.kind === "community-image") return false;
      const modelId = resolveCivitaiModelId(f);
      const versionId = f.versionId ?? f.modelVersionId;
      if (modelId == null && !(versionId != null && Number(versionId) > 0)) return false;
      const key = `fav:${modelId ?? "v"}:${versionId ?? ""}`;
      if (enrichAttemptedRef.current.has(key)) return false;
      return libraryMetaIncomplete(f);
    });
    if (!need.length) return;
    for (const f of need) {
      const modelId = resolveCivitaiModelId(f);
      const versionId = f.versionId ?? f.modelVersionId;
      enrichAttemptedRef.current.add(`fav:${modelId ?? "v"}:${versionId ?? ""}`);
    }
    const concurrency = Math.min(2, need.length);
    let cursor = 0;
    /** @type {{ fav: object, live: object }[]} */
    const merges = [];
    const worker = async () => {
      while (cursor < need.length) {
        const fav = need[cursor++];
        try {
          let data;
          const modelId = resolveCivitaiModelId(fav);
          const versionId = fav.versionId ?? fav.modelVersionId;
          if (modelId != null) {
            data = await fetchCivitaiJson(`/v1/civitai/models/${modelId}`);
          } else {
            data = await fetchCivitaiJson(`/v1/civitai/model-versions/${versionId}`);
          }
          const model = data?.model || data;
          if (!model) continue;
          const live = applyCivitaiVariant(
            {
              ...fav,
              ...model,
              modelId: resolveCivitaiModelId(model) ?? modelId ?? fav.modelId,
              id: resolveCivitaiModelId(model) ?? model.id ?? fav.id,
            },
            fav.versionId ?? model.versionId,
            fav.fileId ?? model.fileId,
          );
          merges.push({ fav, live });
        } catch {
          /* ignore per-favorite resolve failures — do not mark gone from enrich 404s */
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (!merges.length) return;
    // One state write + one studio persist so concurrent hydrates cannot clobber.
    setFavorites((prev) => {
      let changed = false;
      let next = prev;
      for (const { fav, live } of merges) {
        next = next.map((f) => {
          if (!favoriteAssetsMatch(f, live) && !favoriteAssetsMatch(f, fav)) return f;
          const merged = mergeFavoriteFromLive(f, live);
          if (merged !== f) changed = true;
          return merged;
        });
      }
      if (!changed) return prev;
      writeFavorites(next);
      void persistStudio({ favorites: next });
      return next;
    });
  };

  const cancelDownloadJob = async (id) => {
    if (!id) return;
    try {
      await api(`/v1/civitai/jobs/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
      });
      await refreshDownloadJobs();
    } catch (e) {
      setError(e.message);
    }
  };

  /** Clear finished jobs (succeeded/failed/cancelled). Does not cancel in-flight downloads. */
  const clearFinishedDownloadJobs = async () => {
    if (!hasWorker()) return;
    const finished = downloadJobs.filter((j) =>
      ["succeeded", "failed", "cancelled"].includes(String(j?.status || "").toLowerCase()),
    );
    if (finished.length === 0) return;
    try {
      const data = await api("/v1/civitai/jobs/clear", {
        method: "POST",
        body: JSON.stringify({ includeQueued: false }),
      });
      const jobs = Array.isArray(data?.data) ? data.data : [];
      downloadJobsFingerprintRef.current = downloadJobsFingerprint(jobs);
      setDownloadJobs(jobs);
    } catch (e) {
      setError(e.message || "Failed to clear downloads");
    }
  };

  const deleteInstalledAsset = async (asset) => {
    if (!asset?.path) return;
    if (
      !window.confirm(
        `Delete ${asset.name || asset.path} from the worker disk? This cannot be undone.`,
      )
    ) {
      return;
    }
    try {
      await api("/v1/worker/assets", {
        method: "DELETE",
        body: JSON.stringify({ path: asset.path }),
      });
      if (isPinned(asset)) unpinLora(asset);
      await refreshInstalledAssets();
    } catch (e) {
      setError(e.message);
    }
  };

  const setInstalledAsBase = async (asset) => {
    if (!asset?.path) return false;
    try {
      const res = await api("/v1/worker/base-model", {
        method: "PUT",
        body: JSON.stringify({
          model: asset.path,
          baseModel: asset.baseModel || undefined,
        }),
      });
      const nextPath = res?.model || asset.path;
      const nextFamily =
        typeof res?.baseModel === "string" ? res.baseModel : asset.baseModel || "";
      setActiveBasePath(nextPath);
      setLocalBaseModel(nextPath);
      if (nextFamily) setLocalBaseFamily(nextFamily);
      setWorkerStats((prev) =>
        prev
          ? {
              ...prev,
              modelLoaded: {
                ...(prev.modelLoaded || {}),
                model: nextPath,
                baseModel: nextFamily || prev.modelLoaded?.baseModel || null,
              },
            }
          : prev,
      );
      setSavedMsg(`Active base → ${asset.name || nextPath}`);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  };

  const installOne = async (item) => {
    const dest = destPathForAsset(item);
    const modelId = resolveCivitaiModelId(item);
    const thumb = item.thumbnailUrl || item.imageUrls?.[0] || null;
    if (thumb) rememberCivitaiThumb({ modelId, versionId: item.versionId }, thumb);
    try {
      const res = await api("/v1/civitai/install", {
        method: "POST",
        body: JSON.stringify({
          downloadUrl: item.downloadUrl || undefined,
          destPath: dest,
          name: item.name,
          baseModel: item.baseModel || undefined,
          versionId: item.versionId || undefined,
          modelId: modelId ?? undefined,
          fileId: item.fileId || undefined,
          modelType: item.modelType || undefined,
          thumbnailUrl: thumb || undefined,
        }),
      });
      // A plain download never pins. Pin-to-use calls this, then pins or selects the base.
      await refreshDownloadJobs();
      return { dest, jobId: res?.jobId, status: res?.status || "queued" };
    } catch (e) {
      rememberMissingFromError(
        { ...item, versionId: item.versionId, modelId: modelId ?? item.modelId },
        e,
      );
      throw e;
    }
  };

  const waitForInstallJob = async (jobId) => {
    if (!jobId) return null;
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      const data = await api("/v1/civitai/jobs");
      const jobs = Array.isArray(data?.data) ? data.data : [];
      const job = jobs.find((j) => j.id === jobId);
      if (!job) return null;
      const status = String(job.status || "").toLowerCase();
      if (status === "succeeded" || status === "failed" || status === "cancelled") return job;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return null;
  };

  /** Queue a download and resolve the worker path once the job succeeds. Does not pin. */
  const installAssetAndWait = async (item) => {
    const existing = findInstalledForItem(item);
    if (existing?.path) return existing.path;
    if (!hasWorker()) {
      setError(`“${item?.name || "Asset"}” needs a worker before it can be installed.`);
      return null;
    }
    if (!settings?.civitaiConfigured) {
      setError("Add a Civitai key in Settings before installing.");
      return null;
    }
    const active = activeJobForItem(item);
    let jobId = active?.id;
    let dest = active?.destPath || destPathForAsset(item);
    if (!jobId) {
      const queued = await installOne(item);
      jobId = queued.jobId;
      dest = queued.dest || dest;
    }
    setSavedMsg(`Installing “${item?.name || dest}”…`);
    const job = await waitForInstallJob(jobId);
    const status = String(job?.status || "").toLowerCase();
    if (status !== "succeeded") {
      setError(job?.error || `Install of “${item?.name || "asset"}” did not finish.`);
      return null;
    }
    await refreshInstalledAssets({ quiet: true });
    await refreshDownloadJobs();
    return job?.destPath || dest;
  };

  const selectInstalledBase = async (asset) => {
    if (!asset?.path) return;
    if (activeBasePath && activeBasePath === asset.path) return;
    await setInstalledAsBase(asset);
  };

  /** Explicit pin: install a missing LoRA then pin it, and install or select the matching base. */
  const pinToUse = async (item) => {
    if (!item) return;
    const lock = lookupCardKey(item);
    if (pinUseLockRef.current.has(lock)) return;
    pinUseLockRef.current.add(lock);
    setError("");
    try {
      if (isCheckpointAsset(item)) {
        const path = (await findInstalledForItem(item)?.path) || (await installAssetAndWait(item));
        if (!path) return;
        await selectInstalledBase({
          ...item,
          path,
          name: item.name,
          baseModel: item.baseModel,
        });
        setSavedMsg(`Base set to ${item.name || path}.`);
        return;
      }
      if (!isPinnableAsset(item)) {
        setError(`“${item.name || "Asset"}” is not a LoRA or a checkpoint.`);
        return;
      }
      const installed = findInstalledForItem(item);
      const path = installed?.path || (await installAssetAndWait(item));
      if (!path && !installed) return;
      pinLora(
        { ...item, ...(installed || {}), path: path || installed?.path || item.path || null },
        path ? { path } : undefined,
      );
      const family = String(item.baseModel || installed?.baseModel || "").trim();
      if (!family) {
        setSavedMsg(`Pinned “${item.name}”.`);
        return;
      }
      if (
        activeBasePath &&
        checkpointMatchesFamily(
          { baseModel: localBaseFamily, name: localBaseModel, path: activeBasePath },
          family,
        )
      ) {
        setSavedMsg(`Pinned “${item.name}”. Base “${family}” is already selected.`);
        return;
      }
      const onDisk = installedAssets.find(
        (asset) => isCheckpointAsset(asset) && checkpointMatchesFamily(asset, family),
      );
      if (onDisk?.path) {
        await selectInstalledBase(onDisk);
        setSavedMsg(`Pinned “${item.name}”. Base set to ${onDisk.name || onDisk.path}.`);
        return;
      }
      if (!settings?.civitaiConfigured || !hasWorker()) {
        setSavedMsg(
          `Pinned “${item.name}”. No installed checkpoint matches base “${family}”.`,
        );
        return;
      }
      const data = await api(
        `/v1/civitai/search?q=${encodeURIComponent(family)}&limit=4&types=Checkpoint`,
      );
      const candidate = (data.items || []).find((row) => row) || null;
      if (!candidate) {
        setSavedMsg(`Pinned “${item.name}”. No checkpoint matched base “${family}”.`);
        return;
      }
      const basePath = await installAssetAndWait({
        ...candidate,
        modelType: candidate.modelType || "Checkpoint",
      });
      if (!basePath) return;
      await selectInstalledBase({
        ...candidate,
        path: basePath,
        modelType: "Checkpoint",
        baseModel: candidate.baseModel || family,
      });
      setSavedMsg(
        `Pinned “${item.name}”. Installed and selected base ${candidate.name || family}.`,
      );
    } catch (e) {
      const msg = e.message || "Could not pin that asset";
      if (!/already downloading/i.test(msg)) setError(msg);
    } finally {
      pinUseLockRef.current.delete(lock);
    }
  };

  const executeBatch = async (batch, goal) => {
    const sessionId = activeIdRef.current;
    const results = [];
    for (const bp of batch) {
      const data = await runOne(bp);
      if (activeIdRef.current !== sessionId) return results;
      results.push({ ...data, prompt: bp });
    }
    if (activeIdRef.current !== sessionId) return results;
    setBatchResults(results);
    setResult(results[0] || null);
    setModelBrief(results[0]?.enhancedPrompt || "");
    setPrompt(batch[0] || goal);
    pushTurn(goal, results.map((r) => r.artifactId).filter(Boolean));
    const g = await api("/v1/gallery");
    if (activeIdRef.current !== sessionId) return results;
    setGallery(g.items || []);
    return results;
  };

  const executePendingInstalls = async (loras, _opts = {}) => {
    const log = [];
    const list = installableLoras(loras);
    if (!list.length) return log;

    if (!canAutoInstall()) {
      const names = list.map((l) => l.name).join(", ");
      // Worker is optional — skip install and keep generating on OpenRouter when possible.
      const note = hasWorker()
        ? `Would install ${names} — add a Civitai key in Settings to install.`
        : canCloudGenerate()
          ? `LoRAs need a worker; generating with OpenRouter. (Skipped install: ${names})`
          : `LoRAs need a worker URL to install (${names}). Add a worker for custom/local looks, or configure OpenRouter to generate in the cloud.`;
      log.push(note);
      setSavedMsg(note);
      return log;
    }

    for (const item of list) {
      try {
        if (findInstalledForItem(item)) {
          log.push(`Already installed “${item.name}” → ${destPathForAsset(item)}`);
          continue;
        }
        if (activeJobForItem(item)) {
          // Active job → Downloads label color cycle; no chat/composer status line.
          continue;
        }
        const { dest, jobId } = await installOne(item);
        // Queued jobs use the Downloads label color cycle; only log sync installs.
        if (!jobId) log.push(`Installed “${item.name}” → ${dest}`);
      } catch (e) {
        log.push(`Install skipped for “${item.name}”: ${e.message}`);
      }
    }
    return log;
  };

  const applyAssistPlan = (assist, message) => {
    const goal = assist.goal || message;
    const batch =
      Array.isArray(assist.batchPrompts) && assist.batchPrompts.length
        ? assist.batchPrompts
        : [
            `${message} — wide establishing shot.`,
            `${message} — closer framing.`,
            `${message} — cooler, quieter mood.`,
          ];
    const loras = Array.isArray(assist.loras) ? assist.loras : [];
    const pendingInstalls = installableLoras(loras).slice(0, 3);

    setSession((prev) => ({
      ...prev,
      goal,
      sessionNote: assist.sessionNote || prev.sessionNote,
    }));
    setSuggestedLoras(loras);
    setIdeas([]);
    setSuggestNote(assist.sessionNote || "");
    setCivitaiQuery(assist.civitaiQuery || "");
    if (assist.civitaiQuery) {
      setCivitaiQ(assist.civitaiQuery);
      setSearchQueryLocal(assist.civitaiQuery);
    }

    return {
      goal,
      batchPrompts: batch,
      steps: Array.isArray(assist.steps) ? assist.steps : [],
      civitaiQuery: assist.civitaiQuery || "",
      sessionNote: assist.sessionNote || "",
      loras,
      pendingInstalls,
    };
  };

  /** Shortcut: inject a suggest request into chat (tool: suggest_ideas). */
  const suggestIdeas = async () => {
    const topic = prompt.trim() || session.goal || examplePrompt;
    const msg = `Suggest ideas for: ${topic}`;
    setPrompt(msg);
    await submitChat(msg);
  };

  const fetchSessionPlan = async () => {
    const message = prompt.trim() || session.goal || examplePrompt;
    if (!prompt.trim() && !session.goal) setPrompt(examplePrompt);
    const assist = await api("/v1/assist", {
      method: "POST",
      body: JSON.stringify(assistBody("session", message)),
    });
    return applyAssistPlan(assist, message);
  };

  /** Detect Auto-mode questions (ambiguous / high-impact). */
  const detectAutoQuestion = (plan) => {
    if (!prompt.trim() && !session.goal) {
      return {
        kind: "goal",
        text: "Your goal is still vague — use the style example, or type a clearer scene before Freya generates?",
        choices: [
          { id: "example", label: "Use example", value: examplePrompt },
          { id: "as-is", label: "Continue with current text", value: plan.goal },
        ],
      };
    }
    // Only ask about installs when a worker can actually receive them.
    if (plan.pendingInstalls?.length > 1 && canAutoInstall()) {
      return {
        kind: "lora",
        text: "Several LoRAs match — which should Freya install before generating?",
        choices: [
          ...plan.pendingInstalls.map((l) => ({
            id: loraKey(l),
            label: `Install “${l.name}”`,
            value: l,
          })),
          { id: "none", label: "Skip installs — generate only", value: null },
          {
            id: "all",
            label: `Install all ${plan.pendingInstalls.length}`,
            value: "all",
          },
        ],
      };
    }
    return null;
  };

  const executePlan = async (plan, { installs = null, yolo = false } = {}) => {
    const log = [];
    if (plan.civitaiQuery) {
      log.push(`Searched Civitai for “${plan.civitaiQuery}”`);
    }

    let toInstall = [];
    if (installs === "all") toInstall = plan.pendingInstalls || [];
    else if (Array.isArray(installs)) toInstall = installs;
    else if (installs && typeof installs === "object") toInstall = [installs];
    else if (yolo) toInstall = plan.pendingInstalls || [];

    if (toInstall.length) {
      const installLog = await executePendingInstalls(toInstall);
      log.push(...installLog);
    } else if ((plan.pendingInstalls || []).length) {
      log.push(
        yolo
          ? `Skipped LoRA installs (${plan.pendingInstalls.map((l) => l.name).join(", ")})`
          : `LoRA installs left for you (${plan.pendingInstalls.map((l) => l.name).join(", ")})`,
      );
    }

    log.push(`Generating ${plan.batchPrompts.length} variations…`);
    await executeBatch(plan.batchPrompts, plan.goal);
    log.push(`Generated ${plan.batchPrompts.length} images for “${plan.goal}”.`);
    if (agentModel && agentModel !== AUTO_AGENT.id) {
      log.push(`Agent model: ${modelLabel(agentModels, agentModel)}`);
    }
    if (imageModel && imageModel !== AUTO_IMAGE.id) {
      log.push(`Image model: ${modelLabel(imageModels, imageModel)}`);
    }
    if (routerModel && routerModel !== AUTO_ROUTER.id) {
      log.push(`Router model: ${modelLabel(routerModels, routerModel)}`);
    }
    setSessionLog(log);
    setPendingPlan(null);
    setPendingQuestion(null);
    setSuggestNote(
      yolo
        ? plan.sessionNote || "YOLO session complete — Freya ran without pausing."
        : plan.sessionNote || "Session complete. Pin a LoRA or tweak a prompt to iterate.",
    );
  };

  /** Shortcut: inject a run-session request into chat. */
  const runSession = async () => {
    const goal = prompt.trim() || session.goal || examplePrompt;
    const msg = `Run session for: ${goal}`;
    setPrompt(msg);
    await submitChat(msg);
  };

  const confirmPendingActions = async () => {
    if (!pendingPlan?.actions?.length) return;
    const ok = await submitChat(pendingPlan.goal || prompt || examplePrompt, {
      confirm: true,
      actions: pendingPlan.actions.map((a) => ({
        type: a.type,
        args: a.args || {},
      })),
    });
    if (!ok) return;
    setPendingPlan(null);
    setPendingQuestion(null);
    setSavedMsg("Confirmed — Freya ran the proposed tools.");
  };

  const answerQuestion = async (choice) => {
    if (!pendingPlan || !pendingQuestion) return;

    if (choice.value === "settings") {
      setTab("settings");
      setSavedMsg(
        "Add a worker URL (and Civitai key) for LoRA installs — OpenRouter still generates without one.",
      );
      return;
    }

    if (choice.value === "skip" || choice.id === "skip") {
      dismissPending();
      appendMessages({
        role: "assistant",
        content: "Skipped proposed tools — keep chatting whenever you’re ready.",
        at: new Date().toISOString(),
      });
      return;
    }

    if (choice.value === "confirm" || choice.id === "confirm" || choice.id === "all") {
      await confirmPendingActions();
      return;
    }

    // Single LoRA choice — confirm only that install (+ any generate)
    const actions = (pendingPlan.actions || []).filter((a) => {
      if (a.type !== "install_asset") return true;
      if (choice.value && typeof choice.value === "object") {
        return a.args?.name === choice.value.name || a.args?.downloadUrl === choice.value.downloadUrl;
      }
      return false;
    });
    const ok = await submitChat(pendingPlan.goal || prompt || examplePrompt, {
      confirm: true,
      actions: actions.map((a) => ({ type: a.type, args: a.args || {} })),
    });
    if (!ok) return;
    setPendingPlan(null);
    setPendingQuestion(null);
  };

  const dismissPending = () => {
    setPendingPlan(null);
    setPendingQuestion(null);
    setSavedMsg("Dismissed.");
  };

  const persistApiKeys = async (orKey, civKey, { flash = true } = {}) => {
    const wroteOr = Boolean(orKey);
    const wroteCiv = Boolean(civKey);
    if (!wroteOr && !wroteCiv) return null;
    persistStudioTokenLocal();
    const body = {};
    if (wroteOr) body.openrouterApiKey = orKey;
    if (wroteCiv) body.civitaiApiKey = civKey;
    const st = await api("/v1/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    setSettings(st);
    if (wroteOr) setOpenrouterKey("");
    if (wroteCiv) setCivitaiKey("");
    await refresh();
    if (wroteOr) await refreshModels();
    if (flash) {
      const parts = [];
      if (wroteOr) parts.push("OpenRouter");
      if (wroteCiv) parts.push("Civitai");
      const which = `${parts.join(" + ")} key${parts.length > 1 ? "s" : ""} saved`;
      const disk =
        st?.persisted === false
          ? " (warning: secrets file write failed — may not survive API restart)"
          : st?.persisted
            ? " · on API secrets file"
            : "";
      flashSave(
        "settings",
        mock
          ? "Mock API key saved in-memory (reload resets unless you keep this tab open)."
          : `${which}${disk}.`,
      );
    }
    return st;
  };

  const saveSettings = async () => {
    setBusy(true);
    setError("");
    setSavedMsg("");
    setSaveFlash(null);
    cancelPrefsAutosave();
    try {
      // Persist studio bearer first so the PUT below authenticates when FREYA_API_TOKEN is set.
      persistStudioTokenLocal();
      const prefs = privacyAlignmentSnapshot({
        privacyZdr,
        privacyDataCollection,
        chatProviders,
        modelAlignment,
        allowNsfwLocal,
        instructionTone,
        autoFallbacks,
      });
      const body = {
        routerModel,
        chatModel: agentModel,
        imageModel,
        ...prefs,
      };
      const wroteOr = Boolean(openrouterKey.trim());
      const wroteCiv = Boolean(civitaiKey.trim());
      if (wroteCiv) body.civitaiApiKey = civitaiKey.trim();
      if (wroteOr) body.openrouterApiKey = openrouterKey.trim();
      const st = await api("/v1/settings", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      setSettings(st);
      applyPrivacyAlignmentFromSettings(st);
      applyInstructionsFromSettings(st, instructionMode);
      markPrivacyAlignmentSynced(prefs);
      // Clear inputs — keys are never echoed; show on-file badges instead of empty "lost" fields.
      setCivitaiKey("");
      setOpenrouterKey("");
      // Bearer / OpenRouter key may have just been written — refresh catalogs.
      await refresh();
      // Strengthen: prefs affect `/v1/models` — ensure pickers update even if a
      // styles/gallery failure somehow raced ahead of the models fetch.
      await refreshModels();
      const parts = [];
      if (wroteOr) parts.push("OpenRouter");
      if (wroteCiv) parts.push("Civitai");
      const which =
        parts.length > 0 ? `${parts.join(" + ")} key${parts.length > 1 ? "s" : ""} saved` : "Models saved";
      const disk =
        st?.persisted === false
          ? " (warning: secrets file write failed — may not survive API restart)"
          : st?.persisted
            ? " · on API secrets file"
            : "";
      flashSave(
        "models",
        mock
          ? "Mock models saved in-memory (reload resets unless you keep this tab open)."
          : `${which}${disk}.`,
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const saveInstructionPrompt = async () => {
    if (!instructionMode) return;
    setInstructionBusy(true);
    setError("");
    setSavedMsg("");
    try {
      persistStudioTokenLocal();
      const st = await api("/v1/settings", {
        method: "PUT",
        body: JSON.stringify({
          instructionOverrides: {
            [instructionMode]: instructionDraft,
          },
        }),
      });
      setSettings(st);
      applyInstructionsFromSettings(st, instructionMode);
      const disk =
        st?.persisted === false
          ? " (warning: secrets file write failed)"
          : st?.persisted
            ? " · on API secrets file"
            : "";
      flashSave("settings", `System prompt “${instructionMode}” saved${disk}.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setInstructionBusy(false);
    }
  };

  const resetInstructionPrompt = async () => {
    if (!instructionMode) return;
    setInstructionBusy(true);
    setError("");
    setSavedMsg("");
    try {
      persistStudioTokenLocal();
      const st = await api("/v1/settings", {
        method: "PUT",
        body: JSON.stringify({
          instructionOverrides: {
            [instructionMode]: "",
          },
        }),
      });
      setSettings(st);
      applyInstructionsFromSettings(st, instructionMode);
      flashSave(
        "settings",
        `System prompt “${instructionMode}” reset to pack default.`,
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setInstructionBusy(false);
    }
  };

  const clearApiKey = async (which) => {
    const label = which === "openrouter" ? "OpenRouter" : "Civitai";
    if (
      !window.confirm(
        `Remove the saved ${label} API key from this Freya API? Generation / search that needs it will stop until you paste a new key.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setSavedMsg("");
    setSaveFlash(null);
    cancelPrefsAutosave();
    try {
      const body =
        which === "openrouter"
          ? { openrouterApiKey: "" }
          : { civitaiApiKey: "" };
      const st = await api("/v1/settings", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      setSettings(st);
      if (which === "openrouter") {
        setOpenrouterKey("");
        setOrMetrics(null);
      } else {
        setCivitaiKey("");
      }
      await refresh();
      if (which === "openrouter") await refreshModels();
      flashSave(
        "settings",
        mock
          ? `${label} key cleared (mock).`
          : `${label} key cleared · secrets file updated.`,
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const refreshOpenRouterMetrics = async () => {
    setOrMetricsBusy(true);
    setError("");
    try {
      const data = await api("/v1/metrics/openrouter");
      setOrMetrics(data);
    } catch (e) {
      setOrMetrics(null);
      setError(e.message);
    } finally {
      setOrMetricsBusy(false);
    }
  };

  useEffect(() => {
    if (tab !== "metrics") return undefined;
    if (!mock && !hasBrowserBearer() && authStatus?.authRequired) return undefined;
    refreshOpenRouterMetrics();
    return undefined;
  }, [tab, mock, studioToken, authStatus?.authRequired, settings?.openRouterConfigured]);

  // Debounced auto-save of privacy/alignment → rebuild server catalogs → refresh pickers.
  useEffect(() => {
    if (!prefsReadyRef.current) return undefined;
    const snap = privacyAlignmentSnapshot({
      privacyZdr,
      privacyDataCollection,
      chatProviders,
      modelAlignment,
      allowNsfwLocal,
      instructionTone,
      autoFallbacks,
    });
    const fp = privacyAlignmentFingerprint(snap);
    if (fp === prefsFpRef.current) return undefined;

    if (prefsDebounceRef.current) clearTimeout(prefsDebounceRef.current);
    const gen = ++prefsGenRef.current;
    prefsDebounceRef.current = setTimeout(async () => {
      prefsDebounceRef.current = null;
      try {
        persistStudioTokenLocal();
        const st = await api("/v1/settings", {
          method: "PUT",
          body: JSON.stringify(snap),
        });
        if (gen !== prefsGenRef.current) return;
        setSettings(st);
        markPrivacyAlignmentSynced(snap);
        await refreshModels();
      } catch (e) {
        if (gen === prefsGenRef.current) {
          setError(e.message || "Failed to update model catalog prefs");
        }
      }
    }, PREFS_MODELS_DEBOUNCE_MS);

    return () => {
      if (prefsDebounceRef.current) {
        clearTimeout(prefsDebounceRef.current);
        prefsDebounceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: debounce catalog prefs only
  }, [
    privacyZdr,
    privacyDataCollection,
    chatProviders,
    modelAlignment,
    allowNsfwLocal,
    instructionTone,
    autoFallbacks,
  ]);

  // Debounced auto-save of pasted API keys (empty fields leave on-file secrets alone).
  useEffect(() => {
    const orKey = openrouterKey.trim();
    const civKey = civitaiKey.trim();
    if (!orKey && !civKey) return undefined;

    if (apiKeysDebounceRef.current) clearTimeout(apiKeysDebounceRef.current);
    const gen = ++apiKeysGenRef.current;
    apiKeysDebounceRef.current = setTimeout(async () => {
      apiKeysDebounceRef.current = null;
      try {
        await persistApiKeys(orKey, civKey);
      } catch (e) {
        if (gen === apiKeysGenRef.current) {
          setError(e.message || "Failed to save API key");
        }
      }
    }, API_KEYS_DEBOUNCE_MS);

    return () => {
      if (apiKeysDebounceRef.current) {
        clearTimeout(apiKeysDebounceRef.current);
        apiKeysDebounceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: debounce key paste only
  }, [openrouterKey, civitaiKey]);

  /** Map library sort → Civitai API sort (shared bar drives both local + API). */
  const librarySortToCivitaiSort = (sort) => {
    if (sort === "reviews") return "Highest Rated";
    if (sort === "date") return "Newest";
    return "Most Downloaded";
  };

  /** Type multi-select → Civitai `types=` (default: all supported). */
  const civitaiApiTypesFromFilter = (types) => {
    const mapped = [
      ...new Set(
        (Array.isArray(types) ? types : [])
          .filter(Boolean)
          .map((t) => {
            const s = String(t).trim();
            if (/^lycoris$/i.test(s)) return "LoCon";
            if (/^ti$/i.test(s) || /^textual\s*inversion$/i.test(s)) return "TextualInversion";
            return s;
          })
          .filter((t) =>
            CIVITAI_SEARCH_TYPES.split(",").some((ok) => ok.toLowerCase() === t.toLowerCase()),
          ),
      ),
    ];
    return mapped.join(",") || CIVITAI_SEARCH_TYPES;
  };

  const civitaiSearchKey = [
    civitaiQ.trim(),
    civitaiApiTypesFromFilter(searchTypesFilter),
    librarySortToCivitaiSort(searchSortLocal),
    [...searchModels].map((s) => String(s).trim()).filter(Boolean).sort().join(","),
    civitaiSearchLimit,
  ].join("|");

  const searchCivitai = async (opts = {}) => {
    const q = String(opts.query ?? civitaiQ).trim();
    const immediate = Boolean(opts.immediate);
    const append = Boolean(opts.append);
    const cursor = opts.cursor || null;
    // Shared Type / Model filters drive the Civitai API (legacy chips removed).
    const types =
      opts.types != null
        ? civitaiApiTypesFromFilter(opts.types)
        : civitaiApiTypesFromFilter(searchTypesFilter);
    const sort = opts.sort ?? librarySortToCivitaiSort(searchSortLocal);
    // Prefer an explicit list; never join into one invalid Civitai enum token.
    const baseModelList = (
      Array.isArray(opts.baseModels)
        ? opts.baseModels
        : typeof opts.baseModels === "string" && opts.baseModels.trim()
          ? opts.baseModels.split(",")
          : Array.isArray(searchModels)
            ? searchModels
            : []
    )
      .map((s) => String(s || "").trim())
      .filter(Boolean);
    const cap = Math.min(
      CIVITAI_SEARCH_LIMIT_MAX,
      Math.max(CIVITAI_SEARCH_LIMIT_MIN, Number(opts.limit ?? civitaiSearchLimit) || CIVITAI_SEARCH_LIMIT_DEFAULT),
    );
    const key = opts.key || civitaiSearchKey;

    if (!q) {
      const pending = civitaiAbortRef.current;
      pending?.abort();
      civitaiAbortRef.current = null;
      civitaiSearchFlightRef.current = false;
      lastCivitaiSearchQRef.current = "";
      civitaiSearchPagerRef.current = { key: "", cursor: null, done: true };
      setCivitaiItems([]);
      setBusy(false);
      setCivitaiSearchMore(false);
      return;
    }
    // Skip redundant debounced first-page searches; Enter/button always re-runs.
    if (!immediate && !append && q === lastCivitaiSearchQRef.current && key === civitaiSearchPagerRef.current.key) {
      return;
    }

    // Always abort prior first-page and append fetches so stale pages cannot merge.
    civitaiAbortRef.current?.abort();
    if (!append) {
      civitaiSearchPagerRef.current = { key, cursor: null, done: true };
    }
    const ac = new AbortController();
    civitaiAbortRef.current = ac;
    civitaiSearchFlightRef.current = true;

    const already = append
      ? Number(opts.already) >= 0
        ? Number(opts.already)
        : civitaiItems.length
      : 0;
    const pageLimit = Math.min(CIVITAI_SEARCH_PAGE_SIZE, Math.max(1, cap - already));
    if (pageLimit <= 0) {
      civitaiSearchPagerRef.current = { key, cursor: null, done: true };
      civitaiSearchFlightRef.current = false;
      setCivitaiSearchMore(false);
      if (civitaiAbortRef.current === ac) civitaiAbortRef.current = null;
      return;
    }

    if (append) setCivitaiSearchMore(true);
    else {
      setBusy(true);
      setError("");
    }
    try {
      const params = new URLSearchParams();
      params.set("q", q);
      params.set("limit", String(pageLimit));
      params.set("types", types);
      if (sort) params.set("sort", sort);
      // Freya API accepts comma-joined; it splits into repeated upstream baseModels=.
      if (baseModelList.length) params.set("baseModels", baseModelList.join(","));
      if (cursor) params.set("cursor", cursor);
      const data = await api(`/v1/civitai/search?${params}`, { signal: ac.signal });
      if (ac.signal.aborted || civitaiAbortRef.current !== ac) return;
      // Discard when a newer search key replaced this request mid-flight.
      if (civitaiSearchPagerRef.current.key && civitaiSearchPagerRef.current.key !== key) {
        return;
      }
      const incoming = data.items || [];
      setCivitaiItems((prev) => {
        const merged = append ? [...prev, ...incoming] : incoming;
        const seen = new Set();
        const out = [];
        for (const item of merged) {
          const id = item?.id != null ? `id:${item.id}` : loraKey(item);
          if (seen.has(id)) continue;
          seen.add(id);
          out.push(item);
          if (out.length >= cap) break;
        }
        return out;
      });
      const nextCursor = data.nextCursor ? String(data.nextCursor) : "";
      const reachedCap = already + incoming.length >= cap;
      civitaiSearchPagerRef.current = {
        key,
        cursor: nextCursor || null,
        done: !nextCursor || reachedCap || incoming.length === 0,
      };
      lastCivitaiSearchQRef.current = q;
    } catch (e) {
      if (e?.name === "AbortError" || ac.signal.aborted || civitaiAbortRef.current !== ac) return;
      if (!append) setError(e.message);
      civitaiSearchPagerRef.current = { ...civitaiSearchPagerRef.current, done: true };
    } finally {
      const stillOwner = civitaiAbortRef.current === ac;
      if (stillOwner) civitaiAbortRef.current = null;
      // Clear loading when we finished as owner, or when cleared (ref nulled then aborted)
      // and no newer search has taken over. A superseding search keeps flight true itself.
      if (stillOwner || (ac.signal.aborted && civitaiAbortRef.current == null)) {
        civitaiSearchFlightRef.current = false;
        setCivitaiSearchMore(false);
        if (!append) setBusy(false);
      }
    }
  };

  // Backfill Favorites metadata whenever Search/detail cards match stored rows.
  // Functional updater so a concurrent favorite toggle cannot be overwritten.
  useEffect(() => {
    if (!civitaiItems.length) return;
    setFavorites((prev) => {
      if (!prev.length) return prev;
      let changed = false;
      const next = prev.map((f) => {
        const live = civitaiItems.find((item) => favoriteAssetsMatch(f, item));
        if (!live) return f;
        const merged = mergeFavoriteFromLive(f, live);
        if (merged !== f) changed = true;
        return merged;
      });
      if (!changed) return prev;
      writeFavorites(next);
      void persistStudio({ favorites: next });
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: merge when search hits arrive
  }, [civitaiItems]);

  // Search-as-you-type on Agent → Search (debounced; AbortController cancels in-flight).
  useEffect(() => {
    if (tab !== "agent" || agentFocus !== "search") return;
    const q = civitaiQ.trim();
    if (!q) {
      const pending = civitaiAbortRef.current;
      pending?.abort();
      civitaiAbortRef.current = null;
      civitaiSearchFlightRef.current = false;
      lastCivitaiSearchQRef.current = "";
      civitaiSearchPagerRef.current = { key: "", cursor: null, done: true };
      setCivitaiItems([]);
      setBusy(false);
      setCivitaiSearchMore(false);
      return;
    }
    const t = setTimeout(() => {
      civitaiSearchPagerRef.current = { key: civitaiSearchKey, cursor: null, done: true };
      searchCivitai({ query: q, immediate: true, key: civitaiSearchKey });
    }, CIVITAI_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: debounce on query/filters/tab
  }, [civitaiQ, civitaiSearchKey, tab, agentFocus]);

  // Infinite scroll for Agent → Search (same sentinel pattern as community gallery).
  useEffect(() => {
    if (tab !== "agent" || agentFocus !== "search") return undefined;
    const sentinel = civitaiSearchSentinelRef.current;
    if (!sentinel) return undefined;
    const root = sentinel.closest(".pane");
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        const pager = civitaiSearchPagerRef.current;
        if (pager.key !== civitaiSearchKey || pager.done || civitaiSearchFlightRef.current) return;
        if (!pager.cursor) return;
        if (civitaiItems.length >= civitaiSearchLimit) return;
        void searchCivitai({
          append: true,
          cursor: pager.cursor,
          key: civitaiSearchKey,
          immediate: true,
          already: civitaiItems.length,
        });
      },
      { root: root || null, rootMargin: "320px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, agentFocus, civitaiSearchKey, civitaiItems.length, busy, civitaiSearchLimit]);

  useEffect(() => {
    if (tab !== "agent") return;
    // Keep installed + jobs warm so search/favorites/detail can flip Install → Delete / Downloading…
    refreshInstalledAssets();
    refreshDownloadJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, agentFocus]);

  useEffect(() => {
    if (tab !== "worker") return undefined;
    refreshInstalledAssets({ quiet: true });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (menuOpen !== "gen-bundle" || generateBackend !== "local") return undefined;
    refreshInstalledAssets({ quiet: true });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen, generateBackend]);

  useEffect(() => {
    const active = downloadJobs.some((j) =>
      ["queued", "downloading"].includes(j.status),
    );
    const onCivitai = tab === "agent" && agentFocus !== "suggestions";
    // Follow in-flight installs from any tab. Success must refresh worker lists
    // even when this effect restarts because the job just left "downloading".
    if (!active && !(onCivitai && downloadJobs.length > 0)) return undefined;
    const tick = async () => {
      const jobs = await refreshDownloadJobs();
      if (!Array.isArray(jobs)) return;
      const newlySucceeded = [];
      for (const j of jobs) {
        if (j.status !== "succeeded" || !j.id) continue;
        if (!lastSucceededJobIdsRef.current.has(j.id)) {
          lastSucceededJobIdsRef.current.add(j.id);
          newlySucceeded.push(j.id);
        }
      }
      if (newlySucceeded.length) {
        await refreshInstalledAssets({ quiet: true });
      }
    };
    const ms = active || (onCivitai && agentFocus === "downloads") ? 1500 : 5000;
    const t = setInterval(tick, ms);
    const soon = setTimeout(tick, 250);
    return () => {
      clearInterval(t);
      clearTimeout(soon);
    };
    // Poll cadence depends on whether anything is active — not on every jobs array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tab,
    agentFocus,
    downloadJobs.some((j) => ["queued", "downloading"].includes(j.status)),
    downloadJobs.length > 0,
  ]);

  // Drop legacy pinned checkpoints / VAEs so they are never sent as session LoRAs.
  useEffect(() => {
    setSession((prev) => {
      const pinned = prev.pinnedLoras || [];
      const next = pinned.filter(isPinnableAsset);
      if (next.length === pinned.length) return prev;
      return { ...prev, pinnedLoras: next };
    });
  }, [session.pinnedLoras]);

  const installCivitai = async (item) => {
    if (!item.downloadUrl && !item.versionId) {
      setError("No download URL on this card");
      return;
    }
    if (isCivitaiGone(item)) {
      setError(CIVITAI_MISSING_NOTE);
      return;
    }
    if (!hasWorker()) {
      setError(
        "Install needs a diffusion worker. Pin LoRAs manually if you want them for a later session, or use Cloud Generate via OpenRouter.",
      );
      return;
    }
    if (!settings?.civitaiConfigured) {
      setError("Add a Civitai API key in Settings to install LoRAs onto your worker.");
      return;
    }
    if (findInstalledForItem(item)) return;
    const activeJob = activeJobForItem(item);
    if (activeJob) {
      setCivitaiSubview("downloads");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await installOne(item);
      // Progress is the Downloads label color cycle — no toast / status paragraph.
      setCivitaiSubview("downloads");
    } catch (e) {
      if (rememberMissingFromError(item, e)) {
        setError(CIVITAI_MISSING_NOTE);
      } else {
        setError(e.message);
      }
    } finally {
      setBusy(false);
    }
  };

  /** Install / Delete / Downloading… / missing icon action for Civitai cards + detail. */
  const renderInstallAction = (item) => {
    const installed = findInstalledForItem(item);
    if (installed) {
      return (
        <button
          type="button"
          className="ghost danger-ghost icon-btn"
          disabled={busy}
          title={`Delete ${installed.path} from the worker`}
          aria-label="Delete"
          onClick={() => deleteInstalledAsset(installed)}
        >
          <IconTrash />
        </button>
      );
    }
    if (isCivitaiGone(item)) {
      return (
        <button
          type="button"
          className="ghost icon-btn icon-btn-missing"
          disabled
          title={CIVITAI_MISSING_NOTE}
          aria-label={CIVITAI_MISSING_NOTE}
        >
          <IconMissing />
        </button>
      );
    }
    const activeJob = activeJobForItem(item);
    if (activeJob) {
      return (
        <button
          type="button"
          className="ghost icon-btn"
          disabled
          title={`Download in progress → ${activeJob.destPath || destPathForAsset(item)}`}
          aria-label="Downloading"
        >
          <IconDownloadSpin />
        </button>
      );
    }
    return (
      <button
        type="button"
        className="ghost icon-btn"
        disabled={busy}
        title={
          hasWorker()
            ? "Install onto your diffusion worker"
            : "Needs a worker URL — pin for later, or open the Worker tab"
        }
        aria-label={hasWorker() ? "Install" : "Install (needs worker)"}
        onClick={() => installCivitai(item)}
      >
        <IconDownload />
      </button>
    );
  };

  const gallerySrc = (g) => g.url || `/v1/gallery/${g.id}/image`;

  /** Map a gallery row into the session `result` preview shape. */
  const galleryToResult = (g) => {
    if (!g) return null;
    const id = g.artifactId || g.id;
    return {
      ...g,
      artifactId: id,
      url: g.url || gallerySrc(g),
    };
  };

  /** Main preview: explicit selection/generation, else latest gallery item. */
  const previewResult = result || galleryToResult(gallery[0]);
  const previewIsLatest =
    !!previewResult &&
    (!result ||
      previewResult.artifactId === gallery[0]?.id ||
      previewResult.artifactId === gallery[0]?.artifactId);

  /**
   * Parent Gallery tile grid shows every saved work. Session-set batch tiles are rendered
   * separately; omit those ids from the wall so they are not duplicated. Do NOT omit the
   * selected/latest preview — it stays in the grid with `.selected` + under-image controls.
   */
  const galleryPreviewIds = new Set();
  if (batchResults.length > 1) {
    for (const r of batchResults) {
      if (r?.artifactId) galleryPreviewIds.add(r.artifactId);
    }
  }
  const galleryWallItems = gallery.filter((g) => {
    const id = g.id || g.artifactId;
    return id && !galleryPreviewIds.has(id);
  });
  /** Include an in-session preview that is not yet (or no longer) in `gallery`. */
  const galleryGridItems = (() => {
    const items = galleryWallItems.slice();
    const pid = previewResult?.artifactId;
    if (
      previewResult &&
      batchResults.length <= 1 &&
      pid &&
      !galleryPreviewIds.has(pid) &&
      !items.some((g) => (g.id || g.artifactId) === pid)
    ) {
      items.unshift({
        ...previewResult,
        id: pid,
        artifactId: pid,
        url: previewResult.url,
      });
    }
    return items;
  })();

  const selectGalleryPreview = (g) => {
    const next = galleryToResult(g);
    if (!next) return;
    setResult(next);
    setModelBrief(g.enhancedPrompt || "");
    setTab("gallery");
  };

  const deleteGalleryItem = async (id) => {
    if (!id) return;
    if (
      !window.confirm(
        "Delete this generation from the gallery? This cannot be undone.",
      )
    ) {
      return;
    }
    try {
      await api(`/v1/gallery/${id}`, { method: "DELETE" });
      setGallery((prev) =>
        prev.filter((g) => g.id !== id && g.artifactId !== id),
      );
      setBatchResults((prev) => prev.filter((r) => r.artifactId !== id));
      setResult((prev) => (prev?.artifactId === id ? null : prev));
      setSession((prev) => ({
        ...prev,
        turns: (prev.turns || []).map((t) => ({
          ...t,
          artifactIds: (t.artifactIds || []).filter((aid) => aid !== id),
        })),
        messages: (prev.messages || []).map((m) => ({
          ...m,
          artifactIds: (m.artifactIds || []).filter((aid) => aid !== id),
        })),
      }));
    } catch (e) {
      setError(e.message);
    }
  };

  const leaveMock = () => {
    localStorage.removeItem("freya.mock");
    const u = new URL(window.location.href);
    u.searchParams.delete("mock");
    window.location.href = u.toString();
  };

  const stayInMock = () => {
    localStorage.setItem("freya.mock", "1");
  };

  const clearSuggestions = () => {
    setIdeas([]);
    setSuggestedLoras([]);
    setSuggestNote("");
    setCivitaiQuery("");
  };

  const useStyleExample = () => {
    setPrompt(examplePrompt);
    setTab("gallery");
  };

  const conversation = session.messages || [];

  // Keep the newest history in view above the pinned composer.
  useEffect(() => {
    const el = timelineRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [
    activeSessionId,
    conversation.length,
    sessionLog.length,
    ideas.length,
    pendingPlan,
    pendingQuestion,
    chatStatus,
  ]);

  const hasTimeline =
    conversation.length > 0 ||
    Boolean(session.goal) ||
    (session.pinnedLoras || []).length > 0 ||
    Boolean(session.sessionNote);

  const renderLoraCard = (item, { compact = false, layout = "card" } = {}) => {
    const pinned = isPinned(item);
    const favorited = isFavorite(item);
    const pinnable = isPinnableAsset(item);
    const checkpoint = isCheckpointAsset(item);
    const typeLabel = item.modelType || item.kind || "LORA";
    const downloads = formatStat(item.stats?.downloadCount ?? item.downloadCount);
    const reviews = formatStat(item.stats?.thumbsUpCount ?? item.thumbsUp);
    const metricsLabel = [downloads && `↓${downloads}`, reviews && `★${reviews}`]
      .filter(Boolean)
      .join(" ");
    const thumbUrl = pickCivitaiThumb(item, favorites);
    const author = assetAuthor(item);
    const cardKey = item.path ? `path:${item.path}` : loraKey(item);
    const row = layout === "row";
    const canOpenGallery =
      resolveCivitaiModelId(item) != null || Number(item.versionId || item.modelVersionId) > 0;
    const href = civitaiModelPageUrl(item) || item.civitaiUrl || null;
    const linkTone = href ? civitaiLinkTone(href, item) : "sfw";
    const nsfwLink = linkTone === "nsfw";
    const linkHost = nsfwLink ? "civitai.red" : "civitai.com";
    const previewItem =
      civitaiMediaFromUrl(thumbUrl, {
        imageUrls: item.imageUrls || [],
        thumbnailUrl: pickCivitaiStill(item.imageUrls || []) || thumbUrl,
      }) ||
      (item.url || item.thumbnailUrl
        ? {
            ...item,
            url: item.url || item.thumbnailUrl,
            thumbnailUrl: item.thumbnailUrl || item.url,
          }
        : null);
    const actions = (
      <>
        {href ? (
          <a
            className={`ghost icon-btn civitai-open-link ${
              nsfwLink ? "civitai-link-nsfw" : "civitai-link-sfw"
            }`}
            href={href}
            target="_blank"
            rel="noreferrer"
            title={`Open on ${linkHost}`}
            aria-label={`Open on ${linkHost}`}
            onClick={(e) => e.stopPropagation()}
          >
            <IconExternal />
          </a>
        ) : null}
        {canOpenGallery ? (
          <button
            type="button"
            className="ghost icon-btn"
            title="Community images for this model"
            aria-label="Open community gallery"
            onClick={() => openAssetGallery(item)}
          >
            <IconGallery />
          </button>
        ) : null}
        <button
          type="button"
          className={`${favorited ? "primary" : "ghost"} icon-btn`}
          title={favorited ? "Remove from favorites" : "Save to favorites library"}
          aria-label={favorited ? "Unfavorite" : "Favorite"}
          onClick={() => toggleFavorite(item)}
        >
          <IconStar filled={favorited} />
        </button>
        {renderInstallAction(item)}
        {pinnable || checkpoint ? (
          <button
            type="button"
            className={`${pinned && pinnable ? "primary" : "ghost"} icon-btn`}
            title={
              pinned && pinnable
                ? "Unpin from this session"
                : checkpoint
                  ? "Install if needed and set as base"
                  : "Pin to use — installs the LoRA and matching base if needed"
            }
            aria-label={
              pinned && pinnable
                ? "Unpin from session"
                : checkpoint
                  ? "Set as base"
                  : "Pin to use"
            }
            onClick={() => {
              if (pinned && pinnable) unpinLora(item);
              else void pinToUse(item);
            }}
          >
            <IconPin />
          </button>
        ) : null}
      </>
    );
    if (row) {
      return (
        <article key={cardKey} role="row" className="lora-card asset-match-row">
          <button
            type="button"
            className="lora-card-thumb lora-card-thumb-btn"
            onClick={() => openCivitaiDetail(item)}
            title="View details"
          >
            {previewItem ? <CommunityMedia item={previewItem} variant="tile" alt="" /> : null}
            <div className="lora-card-thumb-fallback" aria-hidden="true">
              {typeLabel.slice(0, 4)}
            </div>
            <span className="lora-type-badge">{typeLabel}</span>
            {metricsLabel ? <span className="lora-stat-badge">{metricsLabel}</span> : null}
          </button>
          <div className="lora-card-body">
            <button type="button" className="lora-card-title" onClick={() => openCivitaiDetail(item)}>
              <h4>{item.name}</h4>
            </button>
            {author ? <p className="lora-card-meta">by {author}</p> : null}
            {item.baseModel ? <p className="lora-card-meta">{item.baseModel}</p> : null}
          </div>
          <div className="row lora-card-actions">{actions}</div>
        </article>
      );
    }
    return (
      <article
        key={cardKey}
        className={`lora-card agent-gallery-tile${compact ? " compact" : ""}`}
      >
        <button
          type="button"
          className="agent-gallery-shot lora-card-thumb-btn"
          onClick={() => openCivitaiDetail(item)}
          title="View details"
        >
          {previewItem ? (
            <CommunityMedia item={previewItem} variant="tile" alt="" />
          ) : (
            <span className="agent-gallery-thumb-empty" aria-hidden="true">
              {typeLabel.slice(0, 4)}
            </span>
          )}
          <span className="lora-type-badge">{typeLabel}</span>
          {metricsLabel ? <span className="lora-stat-badge">{metricsLabel}</span> : null}
        </button>
        <div className="agent-gallery-tile-actions">{actions}</div>
        <div className="lora-card-body">
          <button type="button" className="lora-card-title" onClick={() => openCivitaiDetail(item)}>
            <h4>{item.name}</h4>
          </button>
          {author ? <p className="lora-card-meta">by {author}</p> : null}
          {item.baseModel ? <p className="lora-card-meta">{item.baseModel}</p> : null}
          {item.triggerWord ? <p>trigger: {item.triggerWord}</p> : null}
        </div>
      </article>
    );
  };

  const renderGroupedLoraSections = (items, groupBy) => {
    const sections = groupLibraryItems(items, groupBy);
    return (
      <div className="installed-sections">
        {sections.map((sec) => (
          <section key={sec.id} className="installed-section">
            {sec.title ? <h4 className="installed-section-title">{sec.title}</h4> : null}
            <div className="lora-row agent-gallery-list">
              {sec.items.map((item) => renderLoraCard(item))}
            </div>
          </section>
        ))}
      </div>
    );
  };

  const renderAssetLookup = ({ existing, fresh }) => {
    if (!existing.length && !fresh.length) return null;
    const rows = (items) => items.map((item) => renderLoraCard(item, { layout: "row" }));
    return (
      <div className="asset-match-table" role="table" aria-label="Civitai matches">
        {existing.length > 0 && (
          <div className="asset-match-group" role="rowgroup" aria-label="Installed">
            <div className="asset-match-label">Installed</div>
            {rows(existing)}
          </div>
        )}
        {fresh.length > 0 && (
          <div className="asset-match-group" role="rowgroup" aria-label="Other Civitai matches">
            <div className="asset-match-label">Other Civitai matches</div>
            <div className="asset-match-scroll">
              <div className="asset-match-group">{rows(fresh)}</div>
            </div>
          </div>
        )}
      </div>
    );
  };

  const detailModel = civitaiDetail?.model;
  const detailVersions = detailModel?.modelVersions || [];
  const detailSelectedVersion =
    detailVersions.find((v) => String(v.id) === String(detailModel?.versionId)) ||
    detailVersions[0] ||
    null;
  const detailFiles = detailSelectedVersion?.files || [];
  const detailThumbHint = detailModel
    ? pickCivitaiThumb(detailModel, favorites)
    : null;
  const detailImages =
    (detailModel?.imageUrls?.length
      ? detailModel.imageUrls
      : detailThumbHint
        ? [detailThumbHint]
        : detailModel?.thumbnailUrl
          ? [detailModel.thumbnailUrl]
          : []) || [];
  // Each selector thumb must use its own URL — a shared thumbnailUrl made every
  // CommunityMedia tile prefer the same still via communityPreviewSrc.
  const detailImageItems = detailImages
    .map((url) => civitaiMediaFromUrl(url, { imageUrls: detailImages }))
    .filter(Boolean);
  const detailRelated = civitaiDetail?.related || [];
  const detailRecommendedRaw =
    (detailSelectedVersion?.recommendedResources?.length
      ? detailSelectedVersion.recommendedResources
      : detailModel?.recommendedResources) || [];
  const detailRecommendedCards = detailRecommendedRaw
    .map(recommendedResourceCard)
    .filter(Boolean);
  const detailCheckpointRecs = detailRecommendedCards.filter(
    (card) =>
      String(card.modelType || "")
        .toLowerCase()
        .replace(/[\s_-]/g, "") === "checkpoint",
  );
  const detailSuggestionSource = detailCheckpointRecs.length
    ? detailCheckpointRecs
    : detailRecommendedCards;
  const detailSuggestions = detailSuggestionSource.length
    ? detailSuggestionSource.map((model) => ({
        model,
        note: "Recommended base checkpoint",
        relation: "recommended_checkpoint",
      }))
    : detailRelated;
  const detailSuggestionsAreRecommended = detailSuggestionSource.length > 0;

  const assetContext = (item, versionId) => {
    if (!item) return null;
    const modelId = resolveCivitaiModelId(item);
    const raw = versionId ?? item.versionId ?? item.modelVersionId;
    const modelVersionId = raw != null && Number(raw) > 0 ? Number(raw) : null;
    if (modelId == null && modelVersionId == null) return null;
    return {
      modelId: modelId ?? null,
      modelVersionId,
      name: item.name || "This model",
    };
  };
  const chatLookup = presentLookup(suggestedLoras, installedAssets, civitaiQuery || "");
  const chatLookupCount = chatLookup.existing.length + chatLookup.fresh.length;
  const suggestionAsset =
    [...chatLookup.existing, ...chatLookup.fresh, ...installedAssets]
      .map((item) => assetContext(item))
      .find(Boolean) || null;
  const galleryContext =
    (detailModel && assetContext(detailModel, detailSelectedVersion?.id ?? detailModel.versionId)) ||
    agentAsset ||
    suggestionAsset;
  const galleryKey = galleryContext
    ? `${galleryContext.modelId || ""}:${galleryContext.modelVersionId || ""}:${
        settings?.alignment?.allowNsfwLocal ? "nsfw" : "sfw"
      }`
    : "";

  const imageFavorited = (item) => imageFavorites.some((f) => communityItemsMatch(f, item));

  const originForContext = (ctx) => {
    if (!ctx) return null;
    const card = findContextCard(ctx, [
      detailModel,
      ...favorites,
      ...civitaiItems,
      ...suggestedLoras,
      ...installedAssets,
      ...(session?.pinnedLoras || []),
    ]);
    return originFromCard(card, ctx);
  };

  const toggleImageFavorite = (item) => {
    if (!item) return;
    const keys = communityMediaKeys(item);
    if (!keys.length) return;
    setImageFavorites((prev) => {
      const exists = prev.some((f) => communityItemsMatch(f, item));
      const ctx = galleryContext || {
        modelId: item.modelId ?? null,
        modelVersionId: item.modelVersionId ?? item.modelVersionIds?.[0] ?? null,
        name: item.modelName || "",
      };
      const next = exists
        ? prev.filter((f) => !communityItemsMatch(f, item))
        : dedupeCommunityItems([
            communityImageFavorite(item, ctx, originForContext(ctx)),
            ...prev,
          ]).slice(0, 200);
      writeImageFavorites(next);
      return next;
    });
  };

  const metaField = (item, key) => {
    const direct = item?.[key];
    if (direct != null && direct !== "") return direct;
    const nested = item?.meta?.[key];
    if (nested != null && nested !== "") return nested;
    return "";
  };

  /** Copy clears the composer first, then fills prompt, negative, meta, base, and installed LoRA pins. */
  const copyImageInput = async (item) => {
    await resetReproductionInputs({ quiet: true });
    const prompt = String(item?.prompt || "").trim();
    const negative = String(item?.negativePrompt || item?.negative || "").trim();
    const sampler = metaField(item, "sampler");
    const steps = metaField(item, "steps");
    const cfg = metaField(item, "cfg");
    const clipSkip = metaField(item, "clipSkip");
    const seed = metaField(item, "seed");
    const size = metaField(item, "size");
    const hasAnything = [prompt, negative, sampler, steps, cfg, clipSkip, seed, size].some(
      (value) => value !== "" && value != null,
    );
    if (!hasAnything && !item?.checkpoint) {
      setCommunityNote("");
      setCommunityErr("This image has no prompt or generation data to copy.");
      return;
    }
    const postResourcesEarly = Array.isArray(item?.resources) ? item.resources : [];
    const lorasToPinEarly = installedLorasToPinFromCommunity(
      item,
      installedAssets,
      galleryContext,
    );
    const promptWithTriggers = appendMissingLoraTriggers(prompt, lorasToPinEarly);
    if (promptWithTriggers) setPrompt(promptWithTriggers);
    const next = {
      ...BLANK_GEN_META,
      sampler: sampler === "" ? "" : String(sampler),
      cfg,
      steps,
      clipSkip,
      seed,
      size: size ? String(size) : "",
      negativePrompt: negative,
      enhance: "off",
      source: "gallery",
      sourceLabel: "Community image",
      locked: true,
    };
    genMetaDirtyRef.current = true;
    genMetaRef.current = next;
    setGenMeta(next);
    try {
      await saveGenMeta(next, { source: "gallery", sourceLabel: "Community image" });
    } catch {
      /* the form already holds the image's values */
    }

    const ctx = {
      modelId: item?.modelId ?? galleryContext?.modelId ?? null,
      modelVersionId: item?.modelVersionId ?? galleryContext?.modelVersionId ?? null,
      name: item?.modelName || galleryContext?.name || "",
    };
    let origin = mergeOrigin(originForContext(ctx), item?.fallbackCheckpoint || null);
    let base = installedBaseForCommunityImage(item, installedAssets, origin);
    const modelId = ctx.modelId || origin?.modelId;
    if (!base && modelId && settings?.civitaiConfigured) {
      try {
        const data = await fetchCivitaiJson(`/v1/civitai/models/${modelId}`);
        const model = data?.model || data;
        origin = mergeOrigin(
          originFromCard(model, {
            ...ctx,
            modelVersionId: ctx.modelVersionId || model?.versionId || null,
            name: ctx.name || model?.name || "",
          }),
          origin,
        );
        base = installedBaseForCommunityImage(item, installedAssets, origin);
      } catch {
        /* metadata lookup only — this button does not download */
      }
    }
    const imageCheckpoint = findInstalledResource(
      checkpointResourceOf(item),
      (installedAssets || []).filter(isCheckpointAsset),
    );
    const baseName = base?.name || base?.path || "";
    const recommendedInstead = Boolean(base?.path && !imageCheckpoint && item?.checkpoint);
    let baseNote = "";
    if (base?.path) {
      if (activeBasePath && sameCheckpointPath(activeBasePath, base.path)) {
        baseNote = recommendedInstead
          ? ` Checkpoint “${item.checkpoint}” is not installed. Base already ${baseName}.`
          : ` Base already ${baseName}.`;
      } else {
        const ok = await setInstalledAsBase(base);
        if (!ok) {
          baseNote = " The checkpoint is installed, but the base was not changed.";
        } else if (recommendedInstead) {
          baseNote = ` Checkpoint “${item.checkpoint}” is not installed. Base set to recommended ${baseName}.`;
        } else {
          baseNote = ` Base set to ${baseName}.`;
        }
      }
    } else if (item?.checkpoint) {
      baseNote = ` Checkpoint “${item.checkpoint}” is not installed.`;
    }

    const postResources = postResourcesEarly;
    const lorasToPin = lorasToPinEarly;
    const pinNames = [];
    const freshPins = [];
    for (const lora of lorasToPin) {
      const resource = postResourceForLora(lora, postResources);
      const scale = loraScaleDefault(lora, {}, resource?.weight);
      freshPins.push({
        id: lora.id,
        name: lora.name,
        modelType: lora.modelType || lora.kind || "LORA",
        downloadUrl: lora.downloadUrl,
        triggerWord: lora.triggerWord || null,
        baseModel: lora.baseModel || null,
        path: lora.path || null,
        versionId:
          positiveId(resource?.modelVersionId ?? lora.versionId) ?? lora.versionId ?? null,
        modelId: positiveId(resource?.modelId ?? lora.modelId) ?? lora.modelId ?? null,
        scale,
      });
      pinNames.push(`${lora.name || lora.path || "LoRA"}@${scale}`);
    }
    setSession((prev) => {
      void persistStudio({ pinnedLoras: freshPins });
      return { ...prev, pinnedLoras: freshPins };
    });
    const pinNote = pinNames.length ? ` Pinned ${pinNames.join(", ")}.` : "";

    let copied = false;
    try {
      copied = await copyCommunityInput({ prompt, negativePrompt: negative });
    } catch {
      copied = false;
    }
    setCommunityErr("");
    const clip = copied ? " Copied the prompt and negative prompt." : "";
    setCommunityNote(
      `Filled the prompt, negative prompt, and generation meta. Enhance off — prompt as-is.${pinNote}${baseNote}${clip}`,
    );
  };

  const applyGalleryArtifact = async (item) => {
    const id = item?.artifactId || item?.id;
    if (!id) return;
    try {
      const data = await api(`/v1/gallery/${id}/apply`, { method: "POST", body: "{}" });
      const applied = data.applied || {};
      if (applied.prompt) setPrompt(applied.prompt);
      if (applied.settings) applyGenMeta(applied.settings);
      if (Array.isArray(applied.pinnedLoras)) {
        setSession((prev) => ({ ...prev, pinnedLoras: applied.pinnedLoras }));
        void persistStudio({ pinnedLoras: applied.pinnedLoras });
      }
      if (applied.baseNote) setSavedMsg(applied.baseNote);
      await refreshInstalledAssets({ quiet: true });
    } catch (e) {
      setError(e.message);
    }
  };

  /** Load this image's settings into the composer, then open it for another pass (apply + remix). */
  const remixGalleryArtifact = async (item) => {
    const id = item?.artifactId || item?.id;
    if (!id) return;
    const asResult = galleryToResult(item) || item;
    setResult(asResult);
    setModelBrief(asResult.enhancedPrompt || "");
    setTab("gallery");
    await applyGalleryArtifact(item);
    try {
      const remix = await api(`/v1/gallery/${id}/remix`, { method: "POST", body: "{}" });
      if (remix.prompt) setPrompt(remix.prompt);
    } catch (e) {
      setError(e.message);
    }
  };

  const renderFreyaGalleryActions = (item) => {
    const id = item?.artifactId || item?.id;
    return (
      <>
        {id ? (
          <button
            type="button"
            className="ghost icon-btn"
            title="Load settings and remix this image"
            aria-label="Remix"
            onClick={(e) => {
              e.stopPropagation();
              void remixGalleryArtifact(item);
            }}
          >
            <IconRemix />
          </button>
        ) : null}
        <MediaDownload
          src={gallerySrc(item)}
          item={galleryToResult(item) || item}
          className="ghost icon-btn"
          onError={setError}
        />
        {id ? (
          <button
            type="button"
            className="ghost icon-btn"
            title="Delete from gallery"
            aria-label="Delete from gallery"
            onClick={(e) => {
              e.stopPropagation();
              deleteGalleryItem(id);
            }}
          >
            <IconTrash />
          </button>
        ) : null}
      </>
    );
  };

  const renderCivitaiDetailActions = () => {
    if (!detailModel) return null;
    const installed =
      findInstalledForItem(detailModel) ||
      (detailModel.path
        ? installedAssets.find((a) => a.path === detailModel.path)
        : null);
    const isCkpt =
      installed &&
      (installed.kind === "checkpoint" || (installed.path || "").startsWith("checkpoints/"));
    const isActive = installed && activeBasePath && activeBasePath === installed.path;
    const href = civitaiModelPageUrl(
      detailModel,
      detailSelectedVersion?.id ?? detailModel.versionId,
    );
    const nsfwLink = modelPageIsNsfw(detailModel, detailSelectedVersion);
    const linkHost = nsfwLink ? "civitai.red" : "civitai.com";
    return (
      <>
        {href ? (
          <a
            className={`ghost icon-btn civitai-open-link ${
              nsfwLink ? "civitai-link-nsfw" : "civitai-link-sfw"
            }`}
            href={href}
            target="_blank"
            rel="noreferrer"
            title={`Open on ${linkHost}`}
            aria-label={`Open on ${linkHost}`}
          >
            <IconExternal />
          </a>
        ) : null}
        {resolveCivitaiModelId(detailModel) != null ||
        Number(detailSelectedVersion?.id ?? detailModel.versionId) > 0 ? (
          <button
            type="button"
            className="ghost icon-btn"
            title="Community images for this model"
            aria-label="Open community gallery"
            onClick={() =>
              openAssetGallery(detailModel, detailSelectedVersion?.id ?? detailModel.versionId)
            }
          >
            <IconGallery />
          </button>
        ) : null}
        <button
          type="button"
          className={`${isFavorite(detailModel) ? "primary" : "ghost"} icon-btn`}
          title={
            isFavorite(detailModel) ? "Remove from favorites" : "Save to favorites library"
          }
          aria-label={isFavorite(detailModel) ? "Unfavorite" : "Favorite"}
          onClick={() => toggleFavorite(detailModel)}
        >
          <IconStar filled={isFavorite(detailModel)} />
        </button>
        {renderInstallAction(detailModel)}
        {isPinnableAsset(detailModel) || isCheckpointAsset(detailModel) ? (
          <button
            type="button"
            className={`${isPinned(detailModel) ? "primary" : "ghost"} icon-btn`}
            title={
              isPinned(detailModel)
                ? "Unpin from this session"
                : isCheckpointAsset(detailModel)
                  ? "Install if needed and set as base"
                  : "Pin to use — installs the LoRA and matching base if needed"
            }
            aria-label={
              isPinned(detailModel)
                ? "Unpin from session"
                : isCheckpointAsset(detailModel)
                  ? "Set as base"
                  : "Pin to use"
            }
            onClick={() =>
              isPinned(detailModel) ? unpinLora(detailModel) : void pinToUse(detailModel)
            }
          >
            <IconPin />
          </button>
        ) : null}
        {isCkpt ? (
          <button
            type="button"
            className={`${isActive ? "primary" : "ghost"} icon-btn`}
            disabled={isActive}
            title={isActive ? "Active base" : "Set as base"}
            aria-label={isActive ? "Active base" : "Set as base"}
            onClick={() => setInstalledAsBase(installed)}
          >
            <IconPin />
          </button>
        ) : null}
      </>
    );
  };

  const renderCommunityActions = (item) => {
    const saved = imageFavorited(item);
    const installableMissing = communityInstallableMissing(item, installedAssets);
    const resolvableMissing = installableMissing.filter((r) => !isCivitaiGone(r));
    const unresolvedMissing = installableMissing.filter((r) => isCivitaiGone(r));
    const queuing = communityInstallId === item.id;
    const downloading = installableMissing.some((r) => {
      const card = cardFromCommunityResource(r);
      return card && activeJobForItem(card);
    });
    const missingNames = resolvableMissing
      .map((r) => r.name)
      .filter(Boolean)
      .join(", ");
    const goneNames = unresolvedMissing
      .map((r) => r.name)
      .filter(Boolean)
      .join(", ");
    const linkTone = item.civitaiUrl ? civitaiLinkTone(item.civitaiUrl, item) : "sfw";
    const linkHost = linkTone === "nsfw" ? "civitai.red" : "civitai.com";
    const needsInstall = resolvableMissing.length > 0;
    const allGone = !needsInstall && unresolvedMissing.length > 0;
    let installSlot;
    if (allGone) {
      installSlot = (
        <button
          type="button"
          className="ghost icon-btn icon-btn-missing"
          disabled
          title={`${CIVITAI_MISSING_NOTE}${goneNames ? `: ${goneNames}` : ""}`}
          aria-label={CIVITAI_MISSING_NOTE}
        >
          <IconMissing />
        </button>
      );
    } else if (needsInstall) {
      installSlot = (
        <button
          type="button"
          className="ghost icon-btn"
          disabled={queuing || downloading}
          title={
            queuing || downloading
              ? "Downloading missing dependencies…"
              : `Install missing${missingNames ? `: ${missingNames}` : ""}. Does not change the base.`
          }
          aria-label={
            queuing || downloading ? "Downloading missing dependencies" : "Install missing"
          }
          onClick={(e) => {
            e.stopPropagation();
            void installCommunityMissing(item);
          }}
        >
          {queuing || downloading ? <IconDownloadSpin /> : <IconInstall />}
        </button>
      );
    } else {
      installSlot = (
        <button
          type="button"
          className="ghost icon-btn"
          title="Clear the composer, then fill prompt, negative prompt, and generation meta"
          aria-label="Copy input"
          onClick={(e) => {
            e.stopPropagation();
            void copyImageInput(item);
          }}
        >
          <IconCopy />
        </button>
      );
    }
    return (
      <>
        {item.civitaiUrl ? (
          <a
            className={`ghost icon-btn civitai-open-link ${
              linkTone === "nsfw" ? "civitai-link-nsfw" : "civitai-link-sfw"
            }`}
            href={item.civitaiUrl}
            target="_blank"
            rel="noreferrer"
            title={`Open on ${linkHost}`}
            aria-label={`Open on ${linkHost}`}
            onClick={(e) => e.stopPropagation()}
          >
            <IconExternal />
          </a>
        ) : null}
        <MediaDownload
          src={item.url || item.thumbnailUrl}
          item={{ ...item, filename: communityImageFilename(item) }}
          className="ghost icon-btn"
          onError={(msg) => {
            setCommunityNote("");
            setCommunityErr(msg || "Download failed");
          }}
        />
        <button
          type="button"
          className={`${saved ? "primary" : "ghost"} icon-btn`}
          title={saved ? "Remove from image favorites" : "Favorite this image"}
          aria-label={saved ? "Unfavorite image" : "Favorite image"}
          onClick={(e) => {
            e.stopPropagation();
            toggleImageFavorite(item);
          }}
        >
          <IconStar filled={saved} />
        </button>
        {installSlot}
      </>
    );
  };

  const renderCommunityTile = (item) => {
    const checkpointLine = communityCheckpointLine(item);
    return (
      <li key={communityMediaKeys(item).join("|") || item.id} className="agent-gallery-tile">
        <button
          type="button"
          className="agent-gallery-shot"
          onClick={() => setCommunityDetail(item)}
        >
          <CommunityMedia item={item} variant="tile" alt="" />
        </button>
        <div className="agent-gallery-tile-actions">{renderCommunityActions(item)}</div>
        {checkpointLine ? (
          <div className="agent-gallery-tile-foot">
            <span className="agent-gallery-checkpoint">{checkpointLine}</span>
          </div>
        ) : null}
      </li>
    );
  };

  /** Queue missing generation resources. Does not pin or change the current base. */
  const installCommunityMissing = async (item) => {
    const missing = communityInstallableMissing(item, installedAssets).filter(
      (r) => !isCivitaiGone(r),
    );
    if (!missing.length) {
      const gone = communityInstallableMissing(item, installedAssets).filter((r) =>
        isCivitaiGone(r),
      );
      setCommunityNote("");
      setCommunityErr(
        gone.length
          ? CIVITAI_MISSING_NOTE
          : "Those files only have a name or hash, so there is no Civitai download.",
      );
      return;
    }
    if (!hasWorker()) {
      setCommunityErr("A worker is needed before those files can be installed.");
      return;
    }
    if (!settings?.civitaiConfigured) {
      setCommunityErr("Add a Civitai key in Settings before installing.");
      return;
    }
    setCommunityInstallId(item.id);
    setCommunityErr("");
    let queued = 0;
    let markedGone = 0;
    const problems = [];
    try {
      for (const resource of missing) {
        const card = cardFromCommunityResource(resource);
        if (!card || findInstalledForItem(card)) continue;
        try {
          await installOne(card);
          queued += 1;
        } catch (e) {
          const msg = e.message || "Install failed";
          if (/already (installed|downloading)/i.test(msg)) continue;
          if (rememberMissingFromError(card, e)) {
            markedGone += 1;
            continue;
          }
          problems.push(resource.name ? `${resource.name}: ${msg}` : msg);
        }
      }
      if (queued) {
        setCommunityNote(
          `Queued ${queued} download${queued === 1 ? "" : "s"}. The current base is unchanged.`,
        );
      } else if (!problems.length && !markedGone) {
        setCommunityNote("Those files are already installed or downloading. The current base is unchanged.");
      }
      if (markedGone && !queued && !problems.length) {
        setCommunityErr(CIVITAI_MISSING_NOTE);
      } else if (problems.length) {
        setCommunityErr(problems.join("; "));
      }
    } finally {
      setCommunityInstallId(null);
    }
  };

  const rememberCommunityPage = (data, { key, requested, append, added }) => {
    const nextCursor = data?.nextCursor ? String(data.nextCursor) : "";
    const nextPage = Number(data?.nextPage);
    const hasPage = Number.isFinite(nextPage) && nextPage > 0;
    const sameCursor = Boolean(requested && nextCursor && requested === nextCursor);
    communityPagerRef.current = {
      key,
      cursor: nextCursor || null,
      page: nextCursor ? null : hasPage ? nextPage : null,
      done: (!nextCursor && !hasPage) || sameCursor || (append && added === 0),
    };
  };

  const fetchCommunityPage = async (ctx, { cursor, page, append, key }) => {
    const q = new URLSearchParams();
    if (ctx.modelId) q.set("modelId", String(ctx.modelId));
    if (ctx.modelVersionId) q.set("modelVersionId", String(ctx.modelVersionId));
    q.set("limit", String(COMMUNITY_PAGE_SIZE));
    if (cursor) q.set("cursor", cursor);
    else if (page) q.set("page", String(page));
    const data = await api(`/v1/civitai/images?${q}`);
    if (communityPagerRef.current.key !== key) return;
    const incoming = data.items || [];
    let added = incoming.length;
    setCommunityImages((prev) => {
      const merged = append ? [...prev, ...incoming] : incoming;
      const next = dedupeCommunityItems(merged);
      if (append) {
        added = Math.max(0, next.length - prev.length);
      }
      return next;
    });
    rememberCommunityPage(data, { key, requested: cursor || "", append, added });
    if (!append) setCommunityNote("");
  };

  useEffect(() => {
    if (tab !== "agent" || agentFocus !== "gallery" || !galleryKey) {
      return undefined;
    }
    const ctx = galleryContext;
    let cancel = false;
    communityPagerRef.current = { key: galleryKey, cursor: null, page: null, done: true };
    communityFlightRef.current = true;
    setCommunityBusy(true);
    setCommunityMore(false);
    setCommunityErr("");
    setCommunityImages([]);
    setCommunityDetail(null);
    fetchCommunityPage(ctx, { append: false, key: galleryKey })
      .catch((e) => {
        if (cancel) return;
        setCommunityImages([]);
        communityPagerRef.current = { key: galleryKey, cursor: null, page: null, done: true };
        setCommunityErr(e.message || "Could not load community images");
      })
      .finally(() => {
        if (cancel) return;
        communityFlightRef.current = false;
        setCommunityBusy(false);
      });
    return () => {
      cancel = true;
      communityFlightRef.current = false;
    };
  }, [tab, agentFocus, galleryKey]);

  useEffect(() => {
    if (tab !== "agent" || agentFocus !== "gallery" || !galleryKey) return undefined;
    const sentinel = communitySentinelRef.current;
    if (!sentinel) return undefined;
    const root = sentinel.closest(".pane");
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        const pager = communityPagerRef.current;
        if (pager.key !== galleryKey || pager.done || communityFlightRef.current) return;
        if (!pager.cursor && !pager.page) return;
        const ctx = galleryContext;
        communityFlightRef.current = true;
        setCommunityMore(true);
        fetchCommunityPage(ctx, {
          cursor: pager.cursor,
          page: pager.page,
          append: true,
          key: galleryKey,
        })
          .catch((e) => {
            setCommunityErr(e.message || "Could not load more community images");
            communityPagerRef.current = { ...communityPagerRef.current, done: true };
          })
          .finally(() => {
            communityFlightRef.current = false;
            setCommunityMore(false);
          });
      },
      { root: root || null, rootMargin: "320px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [tab, agentFocus, galleryKey, communityImages.length, communityBusy]);

  useEffect(() => {
    if (!communityDetail) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setCommunityDetail(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [communityDetail]);

  // Favorites list load: hydrate author/tags/type/base/stats without opening detail.
  useEffect(() => {
    if (!settings?.civitaiConfigured) return undefined;
    if (tab !== "agent" || agentFocus !== "favorites") return undefined;
    const incomplete = favorites.some(libraryMetaIncomplete);
    if (!incomplete) return undefined;
    const t = setTimeout(() => {
      void enrichFavoritesMeta(favorites);
    }, 350);
    return () => clearTimeout(t);
  }, [tab, agentFocus, favorites, settings?.civitaiConfigured]);

  const openAgentLibrary = (id) => {
    setAgentFocus(id);
    setCivitaiSubview(id);
  };

  const renderAgentSubnav = () => (
    <div className="row civitai-subnav" style={{ marginBottom: "0.75rem" }}>
      <button
        type="button"
        className={agentFocus === "suggestions" ? "primary" : "ghost"}
        aria-pressed={agentFocus === "suggestions"}
        onClick={() => setAgentFocus("suggestions")}
      >
        Suggestions
      </button>
      <button
        type="button"
        className={agentFocus === "gallery" ? "primary" : "ghost"}
        aria-pressed={agentFocus === "gallery"}
        onClick={() => setAgentFocus("gallery")}
      >
        Gallery
      </button>
      <button
        type="button"
        className={agentFocus === "meta" ? "primary" : "ghost"}
        aria-pressed={agentFocus === "meta"}
        onClick={() => {
          setAgentFocus("meta");
          if (!genMetaDirtyRef.current) void refreshGenMeta();
        }}
      >
        Meta
      </button>
      {CIVITAI_SUBNAV.filter((s) => !s.end).map(({ id, label }) => {
        const count =
          id === "favorites"
            ? favorites.length + imageFavorites.length
            : id === "installed"
              ? installedAssets.length
              : 0;
        return (
          <button
            key={id}
            type="button"
            className={agentFocus === id ? "primary" : "ghost"}
            aria-pressed={agentFocus === id}
            onClick={() => openAgentLibrary(id)}
          >
            {count ? `${label} (${count})` : label}
          </button>
        );
      })}
      <HelpQ topic="help-civitai" label="Civitai" onOpen={openHelp} />
      {CIVITAI_SUBNAV.filter((s) => s.end).map(({ id, label }) => {
        const activeDl = downloadJobs.some((j) =>
          ["queued", "downloading"].includes(j.status),
        );
        return (
          <button
            key={id}
            type="button"
            className={`civitai-subnav-end${activeDl ? " dl-busy" : ""} ${
              agentFocus === id ? "primary" : "ghost"
            }`}
            aria-pressed={agentFocus === id}
            aria-busy={activeDl || undefined}
            title={activeDl ? "Downloads in progress" : label}
            onClick={() => openAgentLibrary(id)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );

  const ModeIcon = MODE_ICONS[automationMode] || IconSliders;
  const modeOptions = AUTOMATION_MODES.map((id) => {
    const OptIcon = MODE_ICONS[id] || IconSliders;
    return {
      id,
      label: AUTOMATION_LABELS[id],
      icon: <OptIcon />,
    };
  });
  // Until /v1/models loads: Auto-only menu + Auto chip (persisted id kept for restore).
  const agentMenuValue = modelsCatalogReady ? agentModel : AUTO_AGENT.id;
  const imageMenuValue = modelsCatalogReady ? imageModel : AUTO_IMAGE.id;
  const videoMenuValue = modelsCatalogReady ? videoModel : AUTO_VIDEO.id;
  const routerMenuValue = modelsCatalogReady ? routerModel : AUTO_ROUTER.id;
  const agentOptions = modelsCatalogReady
    ? ensureSelectedOption(agentModels, agentModel)
    : PLACEHOLDER_AGENT_MODELS;
  const videoOptions = modelsCatalogReady
    ? ensureSelectedOption(videoModels, videoModel)
    : EMPTY_VIDEO_CATALOG;
  const imageOptions = modelsCatalogReady
    ? ensureSelectedOption(imageModels, imageModel)
    : PLACEHOLDER_IMAGE_MODELS;
  const routerOptions = modelsCatalogReady
    ? ensureSelectedOption(routerModels, routerModel)
    : PLACEHOLDER_ROUTER_MODELS;
  const modelsMenuNote = modelsCatalogReady ? null : MODELS_API_HINT;
  const favoriteTypeTabs = FAVORITE_TYPE_TABS.map((entry) => ({
    ...entry,
    items:
      entry.id === "Images"
        ? imageFavorites
        : favorites.filter(
            (item) =>
              item?.kind !== "community-image" && favoriteTypeId(item) === entry.id,
          ),
  })).filter((entry) => entry.items.length > 0);
  const activeFavoriteType = favoriteTypeTabs.some((entry) => entry.id === favoriteType)
    ? favoriteType
    : favoriteTypeTabs[0]?.id || "";
  const activeFavoriteItems =
    favoriteTypeTabs.find((entry) => entry.id === activeFavoriteType)?.items || [];

  const signedIn =
    mock || hasBrowserBearer() || !(authStatus?.authRequired || settings?.authRequired);
  const needsSignIn = !mock && !signedIn;
  // Login page first — do not send users through Authentik until they pick SSO.
  useEffect(() => {
    if (needsSignIn) setShowLogin(true);
  }, [needsSignIn]);
  const needsGuidelinesAck = signedIn && !guidelinesAcked;
  const topbarUserLabel = sessionUser || (signedIn ? "User" : "");
  const ssoAvailable = authStatus?.ssoAvailable !== false;
  const openRouterOk =
    settings?.openRouterConfigured === true ||
    (settings == null && authStatus?.openRouterConfigured === true);
  const needsOpenRouter = !mock && signedIn && openRouterOk === false && (settings != null || authStatus != null);
  const primaryLocked = needsSignIn || needsOpenRouter || needsGuidelinesAck;
  const primaryLockReason = needsSignIn
    ? AUTH_SIGN_IN_HINT
    : needsGuidelinesAck
      ? "Acknowledge guidelines first"
      : needsOpenRouter
        ? OPENROUTER_HINT
        : "";

  return (
    <div className="shell">
      {mock && (
        <div className="mock-banner" role="status">
          <span className="mock-banner-mark">Mock</span>
          <span className="mock-banner-text">
            In-memory atelier — Suggest, pin LoRAs, and Run session without a live API.
          </span>
          <div className="mock-banner-actions">
            <button type="button" className="ghost mock-banner-btn" onClick={stayInMock}>
              Remember
            </button>
            {mockLocked ? (
              <span className="mock-banner-text" title="Started with VITE_FREYA_MOCK=true">
                Dev mock (restart without VITE_FREYA_MOCK to use live API)
              </span>
            ) : (
              <button type="button" className="ghost mock-banner-btn" onClick={leaveMock}>
                Exit
              </button>
            )}
          </div>
        </div>
      )}

      {(needsSignIn || needsOpenRouter || authCta) && !mock && (
        <div className={`auth-banner${needsSignIn ? " auth-banner-lock" : ""}`} role="status">
          <span className="auth-banner-mark">{needsSignIn ? "Sign in" : "Setup"}</span>
          <span className="auth-banner-text">
            {needsSignIn
              ? authStatus?.note || "Sign in required."
              : needsOpenRouter
                ? "OpenRouter key required — add it under Settings."
                : authCta}
          </span>
          <div className="auth-banner-actions">
            {needsSignIn && (
              <button
                type="button"
                className="ghost auth-banner-btn"
                onClick={() => setShowLogin(true)}
              >
                Sign in
              </button>
            )}
            {needsOpenRouter && (
              <button
                type="button"
                className="ghost auth-banner-btn"
                onClick={() => setTab("settings")}
              >
                Open Settings
              </button>
            )}
            {signedIn && (
              <button type="button" className="ghost auth-banner-btn" onClick={signOut}>
                Sign out
              </button>
            )}
          </div>
        </div>
      )}

      {showLogin && !mock && (
        <div className="login-overlay" role="dialog" aria-modal="true" aria-label="Studio sign in">
          <div className="login-card">
            <h2 className="login-title">Sign in</h2>
            <p className="login-lead">Choose Authentik SSO or the studio admin account.</p>
            {ssoAvailable && (
              <button
                type="button"
                className="primary login-sso"
                disabled={loginBusy}
                onClick={startAuthentikSso}
              >
                Sign in with Authentik
              </button>
            )}
            <div className="login-divider" role="separator">
              <span>or admin</span>
            </div>
            <form className="login-admin" onSubmit={submitLogin}>
              <label className="login-field">
                Username
                <input
                  value={loginUser}
                  onChange={(e) => setLoginUser(e.target.value)}
                  autoComplete="username"
                  disabled={loginBusy}
                />
              </label>
              <label className="login-field">
                Password
                <input
                  type="password"
                  value={loginPass}
                  onChange={(e) => setLoginPass(e.target.value)}
                  autoComplete="current-password"
                  disabled={loginBusy}
                />
              </label>
              {loginError && <p className="err">{loginError}</p>}
              <div className="login-actions">
                <button type="submit" className="ghost" disabled={loginBusy || !loginPass.trim()}>
                  {loginBusy ? "Signing in…" : "Admin sign in"}
                </button>
                {!needsSignIn && (
                  <button
                    type="button"
                    className="ghost"
                    disabled={loginBusy}
                    onClick={() => setShowLogin(false)}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {needsGuidelinesAck && !showLogin && (
        <div
          className="login-overlay guidelines-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="User guidelines"
        >
          <div className="login-card guidelines-card">
            <h2 className="login-title">Guidelines</h2>
            <p className="guidelines-lead">
              Before you continue, acknowledge that you understand how Freya works and who is
              responsible for what you generate.
            </p>
            <GuidelinesBody compact />
            <div className="login-actions">
              <button type="button" className="primary" onClick={acceptGuidelines}>
                Accept &amp; continue
              </button>
            </div>
          </div>
        </div>
      )}

      {chatStatus && <ChatPointer />}
      <header className="topbar">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            <img src="/icon-portrait.png" alt="" width="34" height="34" />
          </span>
          <span className="brand-name">
            Freya<span className="brand-dot">.</span>
          </span>
          <span className="brand-sub">agentic image studio</span>
        </div>
        <div className="topbar-status">
          <button
            type="button"
            className="theme-toggle"
            onClick={toggleTheme}
            title={theme === "dark" ? "Light" : "Dark"}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            aria-pressed={theme === "light"}
          >
            {theme === "dark" ? <IconSun /> : <IconMoon />}
            <span className="sr-only">{theme === "dark" ? "Light" : "Dark"}</span>
          </button>
          {mock && <span className="topbar-mock">mock</span>}
          {settings && isAdmin && (
            <span className="tabs-status" title="Worker is optional — needed for LoRA installs and local/custom generation">
              <span className={`status-dot ${settings.openRouterConfigured ? "on" : ""}`} />
              OpenRouter
              <span className={`status-dot ${settings.civitaiConfigured ? "on" : ""}`} />
              Civitai
              <button
                type="button"
                className="tabs-status-worker"
                onClick={() => setTab("worker")}
                title="Open Worker tab"
              >
                <span
                  className={`status-dot ${
                    workerStats?.reachable
                      ? "on"
                      : settings.diffusionWorkerUrl
                        ? "warn"
                        : ""
                  }`}
                />
                Worker
              </button>
            </span>
          )}
          {signedIn && (
            <div className="topbar-user" title={topbarUserLabel || "Signed in"}>
              <span className="topbar-user-avatar" aria-hidden="true">
                <IconUser />
              </span>
              <span className="topbar-user-name">{topbarUserLabel || "User"}</span>
              <button
                type="button"
                className="topbar-logout"
                onClick={ssoSignOut}
                title="Sign out"
                aria-label="Sign out"
              >
                <IconLogout />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className={`studio${sidebarOpen ? " sidebar-open" : " sidebar-closed"}`}>
        <aside
          id="freya-sessions"
          className="sessions-sidebar"
          aria-label="Session history"
          hidden={!sidebarOpen}
        >
          <div className="sessions-sidebar-head">
            <button type="button" className="primary sessions-new" onClick={startNewSession}>
              Start new session
            </button>
          </div>
          <ul className="session-list" role="listbox" aria-label="Sessions">
            {sessions.some((s) => !s.archived) ? (
              sessions
                .filter((s) => !s.archived)
                .map((s) => {
                  const active = s.id === activeSessionId;
                  const meta = active
                    ? sessionSubjectSummary(prompt, session)
                    : sessionSubjectSummary(s.prompt, {
                        ...(s.session || {}),
                        subject: s.subject || s.session?.subject,
                        summary: s.summary || s.session?.summary,
                      });
                  return (
                    <SessionRow
                      key={s.id}
                      title={meta.subject}
                      summary={meta.summary}
                      tooltip={meta.tooltip}
                      updatedAt={s.updatedAt}
                      createdAt={s.createdAt}
                      imageCount={sessionImageCount(active ? { ...s, session, results: batchResults, result } : s)}
                      active={active}
                      confirming={confirmDeleteId === s.id}
                      onOpen={() => switchSession(s.id)}
                      onArchive={() => setSessionArchived(s.id, true)}
                      onAskDelete={() => setConfirmDeleteId(s.id)}
                      onConfirmDelete={() => deleteSession(s.id)}
                      onCancelDelete={() => setConfirmDeleteId((cur) => (cur === s.id ? null : cur))}
                    />
                  );
                })
            ) : (
              <li className="session-list-empty" role="presentation">No active sessions</li>
            )}
          </ul>
          {sessions.some((s) => s.archived) && (
            <div className="session-archived">
              <button
                type="button"
                className="session-archived-toggle"
                aria-expanded={archivedOpen}
                onClick={() => setArchivedOpen((open) => !open)}
              >
                <span>Archived</span>
                <span className="session-archived-count">
                  {sessions.filter((s) => s.archived).length}
                </span>
              </button>
              {archivedOpen && (
                <ul className="session-list" role="listbox" aria-label="Archived sessions">
                  {sessions
                    .filter((s) => s.archived)
                    .map((s) => {
                      const active = s.id === activeSessionId;
                      const meta = active
                        ? sessionSubjectSummary(prompt, session)
                        : sessionSubjectSummary(s.prompt, {
                            ...(s.session || {}),
                            subject: s.subject || s.session?.subject,
                            summary: s.summary || s.session?.summary,
                          });
                      return (
                        <SessionRow
                          key={s.id}
                          title={meta.subject}
                          summary={meta.summary}
                          tooltip={meta.tooltip}
                          updatedAt={s.updatedAt}
                          createdAt={s.createdAt}
                          imageCount={sessionImageCount(
                            active ? { ...s, session, results: batchResults, result } : s,
                          )}
                          active={active}
                          archived
                          confirming={confirmDeleteId === s.id}
                          onOpen={() => switchSession(s.id)}
                          onUnarchive={() => setSessionArchived(s.id, false)}
                          onAskDelete={() => setConfirmDeleteId(s.id)}
                          onConfirmDelete={() => deleteSession(s.id)}
                          onCancelDelete={() =>
                            setConfirmDeleteId((cur) => (cur === s.id ? null : cur))
                          }
                        />
                      );
                    })}
                </ul>
              )}
            </div>
          )}
        </aside>

      <div
        className={`workspace${workspaceResizing ? " is-resizing" : ""}`}
        ref={workspaceRef}
        style={{ "--workspace-split": `${workspaceSplit}%` }}
      >
        <section className="pane pane-left" aria-label="Prompt and session">
          <div className="timeline" aria-label="Conversation" ref={timelineRef}>
            <div className="timeline-head">
              <h2>Conversation</h2>
              <span className="timeline-count">
                {conversation.length
                  ? `${conversation.length} message${conversation.length === 1 ? "" : "s"}`
                  : "no messages yet"}
              </span>
              <button
                type="button"
                className="ghost session-clear"
                onClick={() => {
                  setSession(emptySession());
                  setPendingPlan(null);
                  setPendingQuestion(null);
                  setSessionLog([]);
                  clearSuggestions();
                }}
              >
                Clear
              </button>
            </div>

            {!hasTimeline && !pendingPlan && !pendingQuestion && sessionLog.length === 0 && (
              <p className="timeline-empty">
                Chat with Freya here. Ask about style, or say “make an image of …” when you want a
                generate. Suggest and Session shortcuts just send a message.
              </p>
            )}

            {(session.pinnedLoras || []).length > 0 && (
              <article className="t-entry t-pins">
                <span className="t-kind">Pinned LoRAs</span>
                <ul className="pin-list">
                  {(session.pinnedLoras || []).map((l) => (
                    <li key={loraKey(l)}>
                      <span>
                        {l.name}
                        {l.baseModel ? ` · base ${l.baseModel}` : ""}
                        {l.triggerWord ? ` · ${l.triggerWord}` : ""}
                        {" · weight "}
                        <input
                          type="number"
                          className="pin-weight"
                          min="0"
                          max="2"
                          step="0.05"
                          value={l.scale ?? 1}
                          onChange={(e) => setPinScale(l, e.target.value)}
                          title="LoRA weight"
                          aria-label={`Weight for ${l.name}`}
                        />
                      </span>
                      <button type="button" className="ghost" onClick={() => unpinLora(l)}>
                        Unpin
                      </button>
                    </li>
                  ))}
                </ul>
              </article>
            )}

            {conversation.map((m, i) => (
              <article
                key={`${m.at || i}-${m.role}-${i}`}
                className={`t-entry t-msg t-${m.role === "user" ? "user" : "assistant"}`}
              >
                <div className="t-meta">
                  <span className="t-kind">{m.role === "user" ? "You" : "Freya"}</span>
                  {m.at && (
                    <time>
                      {new Date(m.at).toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </time>
                  )}
                </div>
                {(() => {
                  const actions = Array.isArray(m.actions) ? m.actions : [];
                  const debug =
                    m.role === "user" ? null : partitionAssistantReply(m.content, actions);
                  const body = debug ? debug.body : m.content;
                  const routeLine =
                    (debug && debug.routeLine) ||
                    (m.role !== "user" ? routeLineForMessage(m) : "");
                  const extraErrors = (debug?.errorLines || []).filter(
                    (line) =>
                      !actions.some(
                        (a) =>
                          a?.status === "error" &&
                          String(line).startsWith(`${a.type} failed:`),
                      ),
                  );
                  const showDebug =
                    m.role !== "user" &&
                    (actions.length > 0 || Boolean(routeLine) || extraErrors.length > 0);
                  return (
                    <>
                      {body ? <p className="t-bubble">{body}</p> : null}
                      {m.role !== "user" &&
                        (() => {
                          const offer = generateOfferForTurn(conversation, i);
                          if (!offer) return null;
                          return (
                            <div className="t-generate-row">
                              <button
                                type="button"
                                className="primary t-generate"
                                disabled={busy}
                                onClick={() => runGenerateOffer(offer)}
                              >
                                Generate
                              </button>
                            </div>
                          );
                        })()}
                      {showDebug && (
                        <details className="t-tools-disclosure">
                          <summary>
                            {actions.length > 0
                              ? `${actions.length} tool${actions.length === 1 ? "" : "s"}`
                              : "debug"}
                          </summary>
                          {routeLine ? <p className="t-debug-route">{routeLine}</p> : null}
                          {(actions.length > 0 || extraErrors.length > 0) && (
                            <ul className="t-tools">
                              {actions.map((a, ai) => (
                                <li
                                  key={`${a.type}-${ai}`}
                                  className={`t-tool t-tool-${a.status || "done"}`}
                                >
                                  <span className="t-tool-type">{a.type}</span>
                                  <span className="t-tool-status">{a.status || "done"}</span>
                                  {a.status === "error" && a.error ? ` — ${a.error}` : ""}
                                </li>
                              ))}
                              {extraErrors.map((line, ei) => (
                                <li key={`err-${ei}`} className="t-tool t-tool-error t-tool-line">
                                  {line}
                                </li>
                              ))}
                            </ul>
                          )}
                        </details>
                      )}
                    </>
                  );
                })()}
                {(m.artifactIds?.length > 0 || referencedAssets(m).length > 0) && (
                  <div className="t-ref-row">
                    {referencedAssets(m).map((item) => (
                      <button
                        key={`asset-${item.name}`}
                        type="button"
                        className="linkish t-ref-link"
                        onClick={() => {
                          setAgentFocus("suggestions");
                          setTab("agent");
                          openCivitaiDetail(item);
                        }}
                      >
                        {item.name}
                      </button>
                    ))}
                    {(m.artifactIds || []).map((id, index) => {
                      const art =
                        batchResults.find((r) => r.artifactId === id) ||
                        (result?.artifactId === id ? result : null) ||
                        gallery.find((g) => g.id === id);
                      const src = art?.url || `/v1/gallery/${id}/image`;
                      const label = imageLinkLabel(art, index);
                      const open = () => {
                        if (art) selectGalleryPreview(art);
                        else setTab("gallery");
                      };
                      return (
                        <span className="t-ref-art" key={id}>
                          <span
                            className="t-thumb"
                            role="button"
                            tabIndex={0}
                            title={label}
                            onClick={open}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                open();
                              }
                            }}
                          >
                            <MediaFigure item={art} src={src} alt={label} />
                          </span>
                          <button
                            type="button"
                            className="linkish t-ref-link"
                            onClick={open}
                          >
                            {label}
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </article>
            ))}

            {chatStatus && (
              <p className="t-live-status" role="status">
                {chatStatus}
              </p>
            )}

            {(session.draft?.status === "interviewing" ||
              session.draft?.status === "ready" ||
              session.draft?.prompt ||
              session.draft?.lastArtifactId) && (
              <aside className="generate-draft" aria-label="Generate draft">
                <div className="generate-draft-head">
                  <span className="session-label">Draft</span>
                  <span className={`generate-draft-status is-${session.draft?.status || "idle"}`}>
                    {session.draft?.status === "interviewing"
                      ? "Interviewing"
                      : session.draft?.status === "ready"
                        ? "Ready"
                        : session.draft?.lastArtifactId
                          ? "Last image"
                          : "Idle"}
                  </span>
                  {session.draft?.lastArtifactId ? (
                    <button
                      type="button"
                      className="ghost generate-draft-refine"
                      disabled={busy || primaryLocked}
                      title="Refine the last generated image using chat context"
                      onClick={() => {
                        const hint = "make it ";
                        setPrompt((prev) => (prev.trim() ? prev : hint));
                      }}
                    >
                      Refine last image
                    </button>
                  ) : null}
                </div>
                {session.draft?.prompt ? (
                  <p className="generate-draft-prompt" title={session.draft.prompt}>
                    {session.draft.prompt.length > 160
                      ? `${session.draft.prompt.slice(0, 160)}…`
                      : session.draft.prompt}
                  </p>
                ) : null}
                {Array.isArray(session.draft?.interview?.pending) &&
                session.draft.interview.pending.length > 0 ? (
                  <p className="hint generate-draft-pending">
                    Still open: {session.draft.interview.pending.join(", ")}
                  </p>
                ) : null}
              </aside>
            )}

            {pendingPlan && (pendingPlan.status === "plan" || pendingPlan.actions?.length) && (
              <aside className="pending-plan" aria-label="Proposed tools">
                <div className="pending-plan-head">
                  <h3>Proposed tools</h3>
                  <button type="button" className="ghost" onClick={dismissPending}>
                    Dismiss
                  </button>
                </div>
                {pendingPlan.goal && (
                  <p className="pending-goal">
                    <span className="session-label">For</span>
                    {pendingPlan.goal}
                  </p>
                )}
                {pendingPlan.steps?.length > 0 && (
                  <ol className="pending-steps">
                    {pendingPlan.steps.map((s, i) => (
                      <li key={`${s.kind}-${i}`}>{s.note || s.kind}</li>
                    ))}
                  </ol>
                )}
                {pendingPlan.pendingInstalls?.length > 0 && (
                  <div className="pending-installs">
                    <span className="session-label">LoRA candidates</span>
                    <ul>
                      {pendingPlan.pendingInstalls.map((l) => (
                        <li key={loraKey(l)}>
                          “{l.name}”
                          {renderInstallAction(l)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="hint">
                  Confirm to run, or switch mode.{" "}
                  <HelpQ topic="help-modes" label="Plan / Auto / YOLO" onOpen={openHelp} />
                </p>
                {pendingPlan.actions?.length > 0 && (
                  <div className="pending-ask-choices">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={confirmPendingActions}
                    >
                      Confirm & run
                    </button>
                    <button type="button" className="ghost" disabled={busy} onClick={dismissPending}>
                      Not now
                    </button>
                  </div>
                )}
              </aside>
            )}

            {pendingQuestion && (
              <aside className="pending-plan pending-ask" aria-label="Freya question">
                <div className="pending-plan-head">
                  <h3>Freya needs a decision</h3>
                  <button type="button" className="ghost" onClick={dismissPending}>
                    Dismiss
                  </button>
                </div>
                <p className="pending-ask-text">{pendingQuestion.text}</p>
                {pendingPlan?.civitaiQuery && (
                  <p className="civitai-search-line" role="status">
                    Civitai search: <strong>{pendingPlan.civitaiQuery}</strong>
                  </p>
                )}
                {pendingPlan?.batchPrompts?.length > 0 && (
                  <p className="hint">
                    Queued: {pendingPlan.batchPrompts.length} variations
                    {pendingPlan.pendingInstalls?.length
                      ? ` · ${pendingPlan.pendingInstalls.length} LoRA candidate(s)`
                      : ""}
                  </p>
                )}
                <div className="pending-ask-choices">
                  {pendingQuestion.choices.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={c.id === "settings" ? "ghost" : "primary"}
                      disabled={busy}
                      onClick={() => answerQuestion(c)}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </aside>
            )}

          </div>

          <div className="compose">
            <div className="compose-head">
              <label className="compose-label" htmlFor="freya-prompt">
                Message Freya
              </label>
              {!prompt.trim() && (
                <button
                  type="button"
                  className="linkish compose-demo-btn"
                  onClick={useStyleExample}
                  title={`Use the featured example — Freya may search Civitai for “${exampleCivitaiQuery}”`}
                >
                  Use example
                </button>
              )}
            </div>
            <textarea
              id="freya-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!busy && !chatStatus && prompt.trim()) submitChat();
                }
              }}
              placeholder={examplePrompt}
              rows={3}
              title="Chat with Freya — Enter to send, Shift+Enter for a new line"
              aria-describedby="freya-prompt-hint"
            />
            <p id="freya-prompt-hint" className="sr-only">
              Chat with Freya. Ask to generate only when you want an image. Mode gates tool
              autonomy. {MODE_HINTS[automationMode]}
            </p>
            {error && (
              <p className="err compose-status">
                {/zdr|zero data retention|data-policy|openrouter\.ai\/settings\/privacy/i.test(
                  error,
                ) ? (
                  <>
                    {error.replace(
                      /https:\/\/openrouter\.ai\/settings\/privacy/gi,
                      "",
                    ).replace(/\s*[—-]\s*Freya Settings.*$/i, "").trim()}{" "}
                    <button
                      type="button"
                      className="linkish"
                      onClick={() => setTab("settings")}
                    >
                      Freya Settings → Privacy
                    </button>
                    {" · "}
                    <a
                      href="https://openrouter.ai/settings/privacy"
                      target="_blank"
                      rel="noreferrer"
                    >
                      OpenRouter privacy
                    </a>
                  </>
                ) : (
                  error
                )}
              </p>
            )}
            {savedMsg && (
              <p className="hint saved-msg compose-status" role="status">
                {savedMsg}
              </p>
            )}
            <div className="composer-bar" aria-label="Chat controls">
              <div className="compose-actions">
                <button
                  type="button"
                  className={`ghost icon-btn sidebar-toggle${sidebarOpen ? " open" : ""}`}
                  aria-pressed={sidebarOpen}
                  aria-controls="freya-sessions"
                  title={sidebarOpen ? "Hide sessions" : "Show sessions"}
                  aria-label={sidebarOpen ? "Hide sessions" : "Show sessions"}
                  onClick={() => setSidebar(!sidebarOpen)}
                >
                  <IconSessions />
                  <span className="sr-only">
                    {sidebarOpen ? "Hide sessions" : "Show sessions"}
                  </span>
                </button>
              </div>
              <div className="chrome-strip" role="toolbar" aria-label="Generation backend">
                <div
                  className="backend-switch"
                  role="group"
                  aria-label="Generation backend"
                >
                  <button
                    type="button"
                    className={`backend-switch-btn${generateBackend === "cloud" ? " is-active" : ""}`}
                    aria-pressed={generateBackend === "cloud"}
                    onClick={() => changeGenerateBackend("cloud")}
                    title="OpenRouter cloud generate"
                  >
                    Cloud
                  </button>
                  <button
                    type="button"
                    className={`backend-switch-btn${generateBackend === "local" ? " is-active" : ""}`}
                    aria-pressed={generateBackend === "local"}
                    disabled={!localBackendOk}
                    onClick={() => changeGenerateBackend("local")}
                    title={
                      localBackendOk
                        ? "Local GPU worker generate"
                        : localBackendReason || "Local worker unavailable"
                    }
                  >
                    Local
                  </button>
                </div>
              </div>
              <div
                className="composer-primary-cluster"
                role="group"
                aria-label="Models, cost, suggest, send, and run session"
              >
                <GroupedChromeMenu
                  className="composer-model-menu"
                  label="Agent, router & mode"
                  icon={<ModeIcon />}
                  align="end"
                  valueLabel={`${modelShortLabel(agentOptions, agentMenuValue)} · ${AUTOMATION_LABELS[automationMode]}`}
                  title={[
                    modelsCatalogReady
                      ? `Agent: ${modelLabel(agentOptions, agentModel)}`
                      : `Agent: Auto — ${MODELS_API_HINT}`,
                    modelsCatalogReady
                      ? `Router: ${modelLabel(routerOptions, routerModel)}`
                      : `Router: Auto — ${MODELS_API_HINT}`,
                    `Mode: ${AUTOMATION_LABELS[automationMode]} — ${MODE_HINTS[automationMode]}`,
                  ].join(" · ")}
                  open={menuOpen === "agent-bundle"}
                  onOpen={(v) => setMenuOpen(v ? "agent-bundle" : null)}
                  sections={[
                    {
                      id: "agent",
                      label: "Agent",
                      icon: <IconAgent />,
                      valueLabel: modelShortLabel(agentOptions, agentMenuValue),
                      options: agentOptions,
                      value: agentMenuValue,
                      onChange: changeAgentModel,
                      menuNote: modelsMenuNote,
                    },
                    {
                      id: "router",
                      label: "Router",
                      icon: <IconRouter />,
                      valueLabel: modelShortLabel(routerOptions, routerMenuValue),
                      options: routerOptions,
                      value: routerMenuValue,
                      onChange: changeRouterModel,
                      menuNote: modelsMenuNote,
                    },
                    {
                      id: "mode",
                      label: "Mode",
                      icon: <ModeIcon />,
                      valueLabel: AUTOMATION_LABELS[automationMode],
                      options: modeOptions,
                      value: automationMode,
                      onChange: setMode,
                    },
                  ]}
                />
                {generateBackend === "cloud" ? (
                  <GroupedChromeMenu
                    className="composer-model-menu"
                    label="Generation models"
                    icon={<IconImage />}
                    align="end"
                    valueLabel={`${modelShortLabel(imageOptions, imageMenuValue)} · ${modelShortLabel(videoOptions, videoMenuValue)}`}
                    title={[
                      modelsCatalogReady
                        ? `Image: ${modelLabel(imageOptions, imageModel)}`
                        : `Image: Auto — ${MODELS_API_HINT}`,
                      modelsCatalogReady
                        ? `Video: ${modelLabel(videoOptions, videoModel)}`
                        : `Video: Auto — ${MODELS_API_HINT}`,
                    ].join(" · ")}
                    open={menuOpen === "gen-bundle"}
                    onOpen={(v) => setMenuOpen(v ? "gen-bundle" : null)}
                    sections={[
                      {
                        id: "image",
                        label: "Image",
                        icon: <IconImage />,
                        valueLabel: modelShortLabel(imageOptions, imageMenuValue),
                        options: imageOptions,
                        value: imageMenuValue,
                        onChange: changeImageModel,
                        menuNote: modelsMenuNote,
                      },
                      {
                        id: "video",
                        label: "Video",
                        icon: <IconVideo />,
                        valueLabel: modelShortLabel(videoOptions, videoMenuValue),
                        options: videoOptions,
                        value: videoMenuValue,
                        onChange: changeVideoModel,
                        menuNote:
                          modelsCatalogReady && videoOptions.length <= 1
                            ? "No T2V models in catalog — OpenRouter video key/plan may be required"
                            : modelsMenuNote,
                      },
                    ]}
                  />
                ) : (
                  <GroupedChromeMenu
                    className="composer-model-menu"
                    label="Local base"
                    icon={<IconImage />}
                    align="end"
                    valueLabel={
                      localBaseModel
                        ? localBaseModel.split("/").pop() || localBaseModel
                        : "Base"
                    }
                    title={
                      localBaseModel
                        ? `Active base: ${localBaseModel}`
                        : "Select worker checkpoint / active base"
                    }
                    open={menuOpen === "gen-bundle"}
                    onOpen={(v) => setMenuOpen(v ? "gen-bundle" : null)}
                    sections={[
                      {
                        id: "base",
                        label: "Base",
                        icon: <IconImage />,
                        valueLabel: localBaseModel
                          ? localBaseModel.split("/").pop() || localBaseModel
                          : "Base",
                        options: localCheckpoints.length
                          ? localCheckpoints.map((c) => ({
                              id: c.path,
                              label: `${c.name || c.id}${c.baseModel ? ` (${c.baseModel})` : ""}`,
                            }))
                          : [
                              {
                                id: "",
                                label: "No checkpoints — install from Civitai",
                                disabled: true,
                              },
                            ],
                        value: localBaseModel,
                        onChange: (id) => {
                          if (id) setComposerBaseModel(id);
                        },
                        menuNote: localBaseBusy
                          ? "Setting active base…"
                          : localBackendReason ||
                            (localCheckpoints.length
                              ? "Worker checkpoint for local generate"
                              : "Install a checkpoint on the worker first"),
                      },
                    ]}
                  />
                )}
                <CostTierMenu
                  value={autoFallbacks.costTier || "medium"}
                  open={menuOpen === "cost"}
                  onOpen={(v) => setMenuOpen(v ? "cost" : null)}
                  onChange={(costTier) =>
                    setAutoFallbacks((prev) =>
                      normalizeAutoFallbacks({ ...prev, costTier }),
                    )
                  }
                />
                <button
                  type="button"
                  className="ghost icon-btn"
                  disabled={primaryLocked || busy}
                  onClick={suggestIdeas}
                  title={primaryLocked ? primaryLockReason : "Suggest ideas (sends a chat message)"}
                  aria-label="Suggest ideas"
                >
                  <IconBulb />
                  <span className="sr-only">Suggest ideas</span>
                </button>
                <button
                  type="button"
                  className={`primary icon-btn icon-btn-primary composer-send${chatStatus ? " composer-stop" : ""}`}
                  disabled={chatStatus ? false : primaryLocked || busy || !prompt.trim()}
                  onClick={() => (chatStatus ? stopChat() : submitChat())}
                  title={
                    chatStatus
                      ? "Stop"
                      : primaryLocked
                        ? primaryLockReason
                        : busy
                          ? "Working…"
                          : "Send message"
                  }
                  aria-label={chatStatus ? "Stop" : busy ? "Working" : "Send message"}
                >
                  {chatStatus ? <IconStop /> : busy ? <IconSpinner /> : <IconSend />}
                  <span className="sr-only">{chatStatus ? "Stop" : busy ? "Working…" : "Send"}</span>
                </button>
                <button
                  type="button"
                  className="ghost icon-btn"
                  disabled={primaryLocked || busy || (!prompt.trim() && !session.goal)}
                  onClick={runSession}
                  title={
                    primaryLocked
                      ? primaryLockReason
                      : `Ask Freya to run a session (${AUTOMATION_LABELS[automationMode]})`
                  }
                  aria-label="Run session"
                >
                  <IconLayers />
                  <span className="sr-only">Run session</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <button
          type="button"
          role="separator"
          className="workspace-split"
          aria-orientation="vertical"
          aria-label="Resize chat and gallery panes"
          aria-valuemin={15}
          aria-valuemax={85}
          aria-valuenow={Math.round(workspaceSplit)}
          title="Drag to resize"
          onPointerDown={onWorkspaceSplitPointerDown}
          onKeyDown={onWorkspaceSplitKeyDown}
        />

        <section className="pane pane-right" aria-label="Gallery and results">
      {tab === "gallery" && !previewResult && gallery.length === 0 && batchResults.length === 0 && (
        <div className="gallery-empty">
          <div className="gallery-empty-art">
            <img
              src="/empty-gallery.png"
              alt="no images yet"
              className="gallery-empty-img"
              draggable={false}
            />
          </div>
        </div>
      )}

      {tab === "gallery" && batchResults.length > 1 && (
        <section className="salon">
          <div className="salon-head">
            <span className="t-kind">Session set</span>
            <p className="salon-sub">Select a work to inspect it. Remix loads its settings for another pass.</p>
          </div>
          <ul className="agent-gallery-list">
            {batchResults.map((r) => (
              <li
                key={r.artifactId || r.url}
                className={`agent-gallery-tile salon-gallery-tile${
                  previewResult?.artifactId === r.artifactId ? " selected" : ""
                }`}
              >
                <button
                  type="button"
                  className="agent-gallery-shot"
                  onClick={() => {
                    setResult(r);
                    setModelBrief(r.enhancedPrompt || "");
                    setTab("gallery");
                  }}
                >
                  <MediaFigure item={r} src={r.url} alt="" />
                </button>
                <div className="agent-gallery-tile-actions">{renderFreyaGalleryActions(r)}</div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {tab === "gallery" && previewResult && (
        <section className="salon salon-single" aria-label="Selected image">
          <div className="salon-head">
            <span className="t-kind">
              {batchResults.length > 1 &&
              batchResults.some((r) => r?.artifactId === previewResult.artifactId)
                ? "Selected variation"
                : previewIsLatest
                  ? "Latest image"
                  : "Selected image"}
            </span>
          </div>
          <figure className="salon-feature">
            <MediaFigure
              item={previewResult}
              src={previewResult.url}
              alt={previewResult.enhancedPrompt || previewResult.prompt || prompt}
            />
          </figure>
        </section>
      )}

      <nav className="tabs" aria-label="Studio sections">
        {visibleTabs.map((t) => (
          <button
            key={t}
            className={tab === t ? "active" : "ghost"}
            onClick={() => setTab(t)}
          >
            {t[0].toUpperCase() + t.slice(1)}
          </button>
        ))}
      </nav>

      {tab === "agent" && agentFocus === "gallery" && (
        <section className="panel agent-gallery" aria-label="Community images">
          {renderAgentSubnav()}
          <p className="hint">
            {galleryContext
              ? `Community images for ${galleryContext.name}${
                  galleryContext.modelVersionId
                    ? ` · version ${galleryContext.modelVersionId}`
                    : ""
                }. Click an image for details. Install missing deps when shown (animated download while queued); after install the same slot becomes Copy. A red ! means the dependency is missing on Civitai.`
              : "Open a model, or use a suggested or installed row, to list community images for that version."}
          </p>
          {(() => {
            const source = communityImages.map(communityLibraryItem);
            const opts = libraryOptionLists(source, galleryQuery);
            return (
              <LibraryFilterBar
                query={galleryQuery}
                onQueryChange={setGalleryQuery}
                queryPlaceholder="Search community images…"
                authors={opts.authors}
                tags={opts.tags}
                types={opts.types}
                models={opts.models}
                selectedAuthors={galleryAuthors}
                selectedTags={galleryTags}
                selectedTypes={galleryTypesFilter}
                selectedModels={galleryModels}
                onAuthorsChange={setGalleryAuthors}
                onTagsChange={setGalleryTags}
                onTypesChange={setGalleryTypesFilter}
                onModelsChange={setGalleryModels}
                sort={gallerySort}
                onSortChange={setGallerySort}
                groupBy={galleryGroupBy}
                onGroupByChange={setGalleryGroupBy}
              />
            );
          })()}
          {communityBusy && <p className="hint">Loading community images…</p>}
          {communityErr && <p className="err">{communityErr}</p>}
          {communityNote && <p className="hint">{communityNote}</p>}
          {!communityBusy && galleryContext && communityImages.length === 0 && !communityErr && (
            <p className="hint">No community images for this version.</p>
          )}
          {(() => {
            const source = communityImages.map(communityLibraryItem);
            const filtered = filterSortLibraryItems(source, {
              query: galleryQuery,
              authors: galleryAuthors,
              tags: galleryTags,
              types: galleryTypesFilter,
              models: galleryModels,
              sort: gallerySort,
              mode: "favorites",
            });
            if (!communityBusy && galleryContext && communityImages.length > 0 && filtered.length === 0) {
              return <p className="hint">No community images match these filters.</p>;
            }
            const sections = groupLibraryItems(filtered, galleryGroupBy);
            return (
              <>
                {sections.map((sec) => (
                  <div key={sec.id}>
                    {sec.title ? <h4 className="installed-section-title">{sec.title}</h4> : null}
                    <ul className="agent-gallery-list">
                      {sec.items.map((item) => renderCommunityTile(item))}
                    </ul>
                  </div>
                ))}
              </>
            );
          })()}
          <div ref={communitySentinelRef} className="agent-gallery-sentinel" />
          {communityMore && <p className="hint">Loading more images…</p>}
        </section>
      )}
      {tab === "agent" &&
        communityDetail &&
        (agentFocus === "gallery" || agentFocus === "favorites") && (
        <div
          className="civitai-modal-backdrop"
          role="presentation"
          onClick={() => setCommunityDetail(null)}
        >
          <div
            className="civitai-modal community-image-modal civitai-asset-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Community image"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="civitai-modal-head">
              <h3>Community image</h3>
              <div className="row lora-card-actions agent-gallery-actions">
                {renderCommunityActions(communityDetail)}
                <button type="button" className="ghost" onClick={() => setCommunityDetail(null)}>
                  Close
                </button>
              </div>
            </div>
            <div className="civitai-asset-modal-main">
              <div className="civitai-modal-gallery">
                <CommunityMedia item={communityDetail} variant="modal" alt="" />
              </div>
              <div className="civitai-modal-body">
                <p>{communityDetail.prompt || "No prompt"}</p>
                {communityDetail.negativePrompt || communityDetail.negative ? (
                  <p className="hint">
                    Negative: {communityDetail.negativePrompt || communityDetail.negative}
                  </p>
                ) : null}
                <p className="hint">
                  {[
                    communityDetail.sampler ?? communityDetail.meta?.sampler,
                    (communityDetail.steps ?? communityDetail.meta?.steps) != null
                      ? `${communityDetail.steps ?? communityDetail.meta?.steps} steps`
                      : "",
                    (communityDetail.cfg ?? communityDetail.meta?.cfg) != null
                      ? `CFG ${communityDetail.cfg ?? communityDetail.meta?.cfg}`
                      : "",
                    (communityDetail.seed ?? communityDetail.meta?.seed) != null
                      ? `seed ${communityDetail.seed ?? communityDetail.meta?.seed}`
                      : "",
                    (communityDetail.clipSkip ?? communityDetail.meta?.clipSkip) != null
                      ? `clip skip ${communityDetail.clipSkip ?? communityDetail.meta?.clipSkip}`
                      : "",
                    communityDetail.size || communityDetail.meta?.size || "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {communityCheckpointLine(communityDetail) ? (
                  <p className="agent-gallery-checkpoint">{communityCheckpointLine(communityDetail)}</p>
                ) : null}
                {(communityDetail.resources || []).some(
                  (r) => !isCheckpointAsset({ modelType: r?.type, type: r?.type }),
                ) ? (
                  <p className="hint">
                    Also used:{" "}
                    {(communityDetail.resources || [])
                      .filter((r) => !isCheckpointAsset({ modelType: r?.type, type: r?.type }))
                      .map((r) => {
                        const weight = r.weight != null ? ` ${r.weight}` : "";
                        return `${r.name}${r.type ? ` (${r.type}${weight})` : ""}`;
                      })
                      .join(", ")}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "agent" && agentFocus === "meta" && (
        <section className="panel gen-meta" aria-label="Generation meta">
          {renderAgentSubnav()}
          <p className="hint gen-meta-source">
            {genMeta.sourceLabel ||
              (genMeta.source === "user"
                ? "Hand edit"
                : genMeta.source === "agent"
                  ? "Set from chat"
                  : "Sampler, CFG, steps, and clip skip for the next local generate.")}
            {genMeta.locked ? " · kept until you use the example again" : ""}
            {genMeta.enhance === "off" ? " · enhance off (prompt as-is)" : ""}
          </p>
          <div className="gen-meta-grid">
            <label>
              Enhance
              <select
                value={genMeta.enhance === "off" ? "off" : "auto"}
                onChange={(e) => patchGenMeta({ enhance: e.target.value })}
                onBlur={() => void flushGenMeta()}
              >
                <option value="auto">Auto</option>
                <option value="off">Off (reproduce)</option>
              </select>
            </label>
            <label>
              Sampler
              <input
                value={genMeta.sampler}
                onChange={(e) => patchGenMeta({ sampler: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
            <label>
              CFG
              <input
                type="number"
                min="0"
                max="30"
                step="0.5"
                value={genMeta.cfg}
                onChange={(e) => patchGenMeta({ cfg: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
            <label>
              Steps
              <input
                type="number"
                min="1"
                max="80"
                step="1"
                value={genMeta.steps}
                onChange={(e) => patchGenMeta({ steps: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
            <label>
              Clip skip
              <input
                type="number"
                min="1"
                max="12"
                step="1"
                value={genMeta.clipSkip}
                onChange={(e) => patchGenMeta({ clipSkip: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
            <label>
              Seed
              <input
                type="number"
                placeholder="random"
                value={genMeta.seed}
                onChange={(e) => patchGenMeta({ seed: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
            <label>
              Quantity
              <input
                type="number"
                min="1"
                max="4"
                step="1"
                value={genMeta.quantity}
                onChange={(e) => patchGenMeta({ quantity: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
            <label>
              Size
              <input
                placeholder="1024x1024"
                value={genMeta.size}
                onChange={(e) => patchGenMeta({ size: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
            <label className="gen-meta-wide">
              Negative prompt
              <textarea
                rows={3}
                value={genMeta.negativePrompt}
                onChange={(e) => patchGenMeta({ negativePrompt: e.target.value })}
                onBlur={() => void flushGenMeta()}
              />
            </label>
          </div>
          {(session.pinnedLoras || []).length > 0 && (
            <ul className="pin-list gen-meta-pins" aria-label="Pinned LoRA weights">
              {(session.pinnedLoras || []).map((l) => (
                <li key={`meta-${loraKey(l)}`}>
                  <span>{l.name}</span>
                  <input
                    type="number"
                    className="pin-weight"
                    min="0"
                    max="2"
                    step="0.05"
                    value={l.scale ?? 1}
                    onChange={(e) => setPinScale(l, e.target.value)}
                    aria-label={`Weight ${l.name}`}
                  />
                </li>
              ))}
            </ul>
          )}
          {genMeta.lastSeed != null && genMeta.lastSeed !== "" && (
            <p className="hint">Last seed {genMeta.lastSeed}</p>
          )}
          {genMeta.samplerNote ? <p className="hint">{genMeta.samplerNote}</p> : null}
          {genMeta.clipSkipApplied === false && genMeta.clipSkip ? (
            <p className="hint">Clip skip {genMeta.clipSkip} is stored. The last generate could not apply it.</p>
          ) : null}
          <div className="row">
            <button type="button" className="ghost" onClick={() => void clearReproductionInputs()}>
              Clear
            </button>
            <button type="button" className="ghost" onClick={() => void useExampleMeta()}>
              Use example
            </button>
          </div>
        </section>
      )}

      {tab === "agent" && agentFocus === "suggestions" && (
        <section className="panel style-rail">
          {renderAgentSubnav()}
          {(ideas.length > 0 || suggestNote) && (
            <div className="suggestions agent-suggestions">
              {suggestNote && <p className="hint">{suggestNote}</p>}
              {ideas.length > 0 && (
                <div className="idea-chips">
                  {ideas.map((idea) => (
                    <button
                      key={idea}
                      type="button"
                      className="idea-chip"
                      onClick={() => {
                        setPrompt(idea);
                        setSession((prev) => ({
                          ...prev,
                          goal: prev.goal || idea,
                        }));
                      }}
                    >
                      {idea}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {chatLookupCount > 0 && (
            <div className="style-matches">
              <div className="style-matches-head">
                <div>
                  <span className="t-kind">Civitai matches</span>
                  {civitaiQuery ? (
                    <p className="style-matches-q">
                      Civitai · <strong>{civitaiQuery}</strong>
                    </p>
                  ) : (
                    <p className="style-matches-q">Suggested for this prompt</p>
                  )}
                </div>
                <button type="button" className="ghost" onClick={clearSuggestions}>
                  Dismiss
                </button>
              </div>
              <p className="hint">
                Installed rows match this lookup by name, filename, or version id. Other Civitai
                hits stay in the list below. Pin a row to use it: that installs the LoRA if it is
                not on the worker, then pins it, and installs or selects the matching base. A
                plain download does not pin.
              </p>
              {renderAssetLookup(chatLookup)}
            </div>
          )}
          {styles.length > 0 &&
            styles.map((s) => (
              <article
                key={s.id}
                className="style-item"
                onClick={() => {
                  setPrompt(s.examplePrompt);
                  setSession((prev) => ({
                    ...prev,
                    goal: prev.goal || s.examplePrompt,
                  }));
                  setTab("gallery");
                }}
              >
                <h3>{s.displayName}</h3>
                <p>{(s.examplePrompt || "").slice(0, 120)}…</p>
                <span className="salon-meta">{s.backend}</span>
              </article>
            ))}
        </section>
      )}

      {tab === "agent" && CIVITAI_AGENT_FOCUS.has(agentFocus) && (
        <section className="panel">
          {renderAgentSubnav()}
          {agentFocus === "search" && (
            <>
              {!settings?.civitaiConfigured && (
                <p className="hint">
                  Add a Civitai key in Settings
                  {mock ? " (any value works in mock)" : ""}.
                </p>
              )}
              {settings?.civitaiConfigured && !hasWorker() && (
                <p className="hint">Worker needed to Install — search / favorite / pin work now.</p>
              )}
              {(() => {
                // Options from full API page — do not haystack-filter by the Civitai query.
                const opts = libraryOptionLists(civitaiItems, "");
                return (
                  <LibraryFilterBar
                    query={searchQueryLocal}
                    onQueryChange={(v) => {
                      setSearchQueryLocal(v);
                      setCivitaiQ(v);
                    }}
                    onQuerySubmit={() => searchCivitai({ immediate: true, query: searchQueryLocal })}
                    queryPlaceholder="Search Civitai…"
                    authors={opts.authors}
                    tags={opts.tags}
                    types={opts.types}
                    models={opts.models}
                    selectedAuthors={searchAuthors}
                    selectedTags={searchTags}
                    selectedTypes={searchTypesFilter}
                    selectedModels={searchModels}
                    onAuthorsChange={setSearchAuthors}
                    onTagsChange={setSearchTags}
                    onTypesChange={setSearchTypesFilter}
                    onModelsChange={setSearchModels}
                    sort={searchSortLocal}
                    onSortChange={setSearchSortLocal}
                    groupBy={searchGroupBy}
                    onGroupByChange={setSearchGroupBy}
                    trailing={
                      <button
                        type="button"
                        className="primary icon-btn icon-btn-primary"
                        disabled={busy}
                        title="Search"
                        aria-label="Search"
                        onClick={() =>
                          searchCivitai({ immediate: true, query: searchQueryLocal })
                        }
                      >
                        <IconSearch />
                      </button>
                    }
                  />
                );
              })()}
              {(() => {
                // API already matched searchQueryLocal — only apply multi-selects + sort locally.
                const list = filterSortLibraryItems(civitaiItems, {
                  query: "",
                  authors: searchAuthors,
                  tags: searchTags,
                  types: searchTypesFilter,
                  models: searchModels,
                  sort: searchSortLocal,
                  mode: "search",
                });
                return renderGroupedLoraSections(list, searchGroupBy);
              })()}
              <div ref={civitaiSearchSentinelRef} className="agent-gallery-sentinel" />
              {civitaiSearchMore ? <p className="hint">Loading more results…</p> : null}
              {civitaiQ.trim() && civitaiItems.length > 0 ? (
                <p className="hint">
                  Showing {civitaiItems.length} of max {civitaiSearchLimit}
                  {civitaiSearchPagerRef.current.done ? "" : " · scroll for more"}
                </p>
              ) : null}
            </>
          )}
          {agentFocus === "favorites" && (
            <>
              {favoriteTypeTabs.length === 0 && imageFavorites.length === 0 ? (
                <div className="gallery-empty">
                  <div className="gallery-empty-art">
                    <img
                      src="/empty-favorites.png"
                      alt="No favorites yet."
                      className="gallery-empty-img"
                      draggable={false}
                    />
                  </div>
                </div>
              ) : (
                <>
                  {(() => {
                    const source = [
                      ...favorites.filter((item) => item?.kind !== "community-image"),
                      ...imageFavorites,
                    ];
                    const opts = libraryOptionLists(source, favoritesQuery);
                    return (
                      <LibraryFilterBar
                        query={favoritesQuery}
                        onQueryChange={setFavoritesQuery}
                        queryPlaceholder="Search favorites…"
                        authors={opts.authors}
                        tags={opts.tags}
                        types={opts.types}
                        models={opts.models}
                        selectedAuthors={favoritesAuthors}
                        selectedTags={favoritesTags}
                        selectedTypes={favoritesTypesFilter}
                        selectedModels={favoritesModels}
                        onAuthorsChange={setFavoritesAuthors}
                        onTagsChange={setFavoritesTags}
                        onTypesChange={setFavoritesTypesFilter}
                        onModelsChange={setFavoritesModels}
                        sort={favoritesSort}
                        onSortChange={setFavoritesSort}
                        groupBy={favoritesGroupBy}
                        onGroupByChange={setFavoritesGroupBy}
                      />
                    );
                  })()}
                  {(() => {
                    const source = [
                      ...favorites.filter((item) => item?.kind !== "community-image"),
                      ...imageFavorites,
                    ];
                    const filtered = filterSortLibraryItems(source, {
                      query: favoritesQuery,
                      authors: favoritesAuthors,
                      tags: favoritesTags,
                      types: favoritesTypesFilter,
                      models: favoritesModels,
                      sort: favoritesSort,
                      mode: "favorites",
                    });
                    if (filtered.length === 0) {
                      return (
                        <div className="gallery-empty">
                          <div className="gallery-empty-art">
                            <img
                              src="/empty-favorites.png"
                              alt="No favorites yet."
                              className="gallery-empty-img"
                              draggable={false}
                            />
                          </div>
                        </div>
                      );
                    }
                    const images = filtered.filter((item) => item?.kind === "community-image");
                    const models = filtered.filter((item) => item?.kind !== "community-image");
                    return (
                      <>
                        {models.length ? renderGroupedLoraSections(models, favoritesGroupBy) : null}
                        {images.length ? (
                          <ul className="agent-gallery-list" style={{ marginTop: "0.75rem" }}>
                            {images.map((item) => renderCommunityTile(item))}
                          </ul>
                        ) : null}
                      </>
                    );
                  })()}
                </>
              )}
            </>
          )}
          {agentFocus === "downloads" && (
            <>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.5rem" }}>
                <span className="label-with-help" style={{ flex: 1 }}>
                  <strong>Queue</strong>
                  <HelpQ topic="help-civitai-downloads" label="Downloads" onOpen={openHelp} />
                </span>
                {hasWorker() &&
                downloadJobs.some((j) =>
                  ["succeeded", "failed", "cancelled"].includes(
                    String(j?.status || "").toLowerCase(),
                  ),
                ) ? (
                  <button
                    type="button"
                    className="ghost icon-btn"
                    title="Clear finished jobs from the list"
                    aria-label="Clear finished jobs"
                    onClick={clearFinishedDownloadJobs}
                  >
                    <IconClear />
                  </button>
                ) : null}
              </div>
              {!hasWorker() ? (
                <p className="hint">Connect a worker to see the download queue.</p>
              ) : downloadJobs.length === 0 ? (
                <div className="gallery-empty">
                  <div className="gallery-empty-art">
                    <img
                      src="/empty-downloads.png"
                      alt="No recent jobs."
                      className="gallery-empty-img"
                      draggable={false}
                    />
                  </div>
                </div>
              ) : (
                <div className="install-job-list">
                  {downloadJobs.map((job) => {
                    const pct =
                      job.percent != null
                        ? Math.min(100, Math.max(0, Number(job.percent)))
                        : job.bytesTotal
                          ? Math.min(
                              100,
                              (Number(job.bytesDone || 0) / Number(job.bytesTotal)) * 100,
                            )
                          : null;
                    const canCancel = ["queued", "downloading"].includes(job.status);
                    return (
                      <article key={job.id} className="install-job-row">
                        <div className="install-job-head">
                          <strong>{job.name || job.destPath || job.id}</strong>
                          <span className={`install-job-status status-${job.status}`}>
                            {job.status}
                          </span>
                        </div>
                        <p className="hint" style={{ margin: "0.25rem 0" }}>
                          {job.destPath}
                          {job.baseModel ? ` · ${job.baseModel}` : ""}
                          {job.modelType ? ` · ${job.modelType}` : ""}
                        </p>
                        <div className="install-job-progress">
                          <div
                            className="install-job-bar"
                            style={{ width: `${pct != null ? pct : job.status === "succeeded" ? 100 : 0}%` }}
                          />
                        </div>
                        <div className="row install-job-meta">
                          <span className="hint">
                            {formatBytes(job.bytesDone)}
                            {job.bytesTotal ? ` / ${formatBytes(job.bytesTotal)}` : ""}
                            {pct != null ? ` (${pct.toFixed(0)}%)` : ""}
                            {job.error ? ` — ${job.error}` : ""}
                          </span>
                          {canCancel ? (
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => cancelDownloadJob(job.id)}
                            >
                              Cancel
                            </button>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
          {agentFocus === "installed" && (
            <>
              {!hasWorker() ? (
                <p className="hint">Connect a worker to manage installed assets.</p>
              ) : installedBusy && installedAssets.length === 0 ? (
                <p className="hint">Loading…</p>
              ) : installedAssets.length === 0 ? (
                <div className="gallery-empty">
                  <div className="gallery-empty-art">
                    <img
                      src="/empty-installed.png"
                      alt="Nothing installed yet."
                      className="gallery-empty-img"
                      draggable={false}
                    />
                  </div>
                </div>
              ) : (
                <>
                  {(() => {
                    const enriched = installedAssets.map((asset) => {
                      const fav = favorites.find((f) => favoriteAssetsMatch(f, asset));
                      const downloads = assetDownloadCount(asset) ?? assetDownloadCount(fav);
                      const reviews = assetReviewCount(asset) ?? assetReviewCount(fav);
                      const tags = assetTags(asset).length
                        ? assetTags(asset)
                        : assetTags(fav || {});
                      return {
                        ...asset,
                        creator: asset.creator || fav?.creator || "",
                        nsfw: asset.nsfw ?? fav?.nsfw,
                        nsfwLevel: asset.nsfwLevel ?? fav?.nsfwLevel,
                        civitaiUrl: asset.civitaiUrl || fav?.civitaiUrl || null,
                        tags,
                        trainedWords:
                          asset.trainedWords?.length
                            ? asset.trainedWords
                            : fav?.trainedWords || undefined,
                        baseModel: asset.baseModel || fav?.baseModel || null,
                        stats: {
                          ...(fav?.stats || {}),
                          ...(asset.stats || {}),
                          ...(downloads != null ? { downloadCount: downloads } : {}),
                          ...(reviews != null ? { thumbsUpCount: reviews } : {}),
                        },
                        publishedAt:
                          asset.publishedAt ||
                          asset.createdAt ||
                          fav?.publishedAt ||
                          fav?.createdAt ||
                          null,
                        favoritedAt: fav?.favoritedAt || null,
                        installedAt: asset.installedAt ?? asset.installed_at ?? null,
                        modelType: asset.modelType || asset.kind || "Asset",
                        modelId: asset.modelId ?? fav?.modelId ?? null,
                        versionId: asset.versionId ?? fav?.versionId ?? null,
                        name: asset.name || asset.id,
                        thumbnailUrl: pickCivitaiThumb(
                          { ...asset, thumbnailUrl: asset.thumbnailUrl },
                          favorites,
                        ),
                      };
                    });
                    const opts = libraryOptionLists(enriched, installedQuery);
                    const filtered = filterSortLibraryItems(enriched, {
                      query: installedQuery,
                      authors: installedAuthors,
                      tags: installedTags,
                      types: installedTypesFilter,
                      models: installedModels,
                      sort: installedSort,
                      mode: "installed",
                    });
                    return (
                      <>
                        <LibraryFilterBar
                          query={installedQuery}
                          onQueryChange={setInstalledQuery}
                          queryPlaceholder="Search installed…"
                          authors={opts.authors}
                          tags={opts.tags}
                          types={opts.types}
                          models={opts.models}
                          selectedAuthors={installedAuthors}
                          selectedTags={installedTags}
                          selectedTypes={installedTypesFilter}
                          selectedModels={installedModels}
                          onAuthorsChange={setInstalledAuthors}
                          onTagsChange={setInstalledTags}
                          onTypesChange={setInstalledTypesFilter}
                          onModelsChange={setInstalledModels}
                          sort={installedSort}
                          onSortChange={setInstalledSort}
                          groupBy={installedGroupBy}
                          onGroupByChange={setInstalledGroupBy}
                        />
                        {installedGroupBy === "type" ? (
                          <div className="installed-sections">
                            {groupInstalledAssets(filtered).map((section) => (
                              <section
                                key={section.id}
                                className="installed-section"
                                aria-label={section.title}
                              >
                                <h3 className="installed-section-title">
                                  {section.title}
                                  <span className="hint"> ({section.items.length})</span>
                                </h3>
                                <div className="lora-row agent-gallery-list">
                                  {section.items.map((card) =>
                                    renderLoraCard(card, {
                                      onAfterPin: isPinnableAsset(card)
                                        ? () => setTab("gallery")
                                        : undefined,
                                    }),
                                  )}
                                </div>
                              </section>
                            ))}
                          </div>
                        ) : (
                          renderGroupedLoraSections(filtered, installedGroupBy)
                        )}
                      </>
                    );
                  })()}
                </>
              )}
            </>
          )}
        </section>
      )}

      {tab === "gallery" && galleryGridItems.length > 0 && (
        <section className="panel salon">
          <div className="salon-head">
            <span className="t-kind">
              {previewResult
                ? previewIsLatest
                  ? "Gallery · latest selected"
                  : "Gallery · selected"
                : "Gallery"}
            </span>
            <p className="salon-sub">
              Select a work to inspect it. Remix loads its settings for another pass.
            </p>
          </div>
          <ul className="agent-gallery-list" aria-label="Gallery wall">
            {galleryGridItems.map((g) => {
              const selected = previewResult?.artifactId === (g.id || g.artifactId);
              const asResult = galleryToResult(g) || g;
              return (
                <li
                  key={g.id || g.artifactId}
                  className={`agent-gallery-tile salon-gallery-tile${selected ? " selected" : ""}`}
                >
                  <button
                    type="button"
                    className="agent-gallery-shot"
                    aria-pressed={selected}
                    title="Select for preview"
                    onClick={() => selectGalleryPreview(g)}
                  >
                    <MediaFigure item={g} src={gallerySrc(g)} alt="" />
                  </button>
                  <div className="agent-gallery-tile-actions">
                    {renderFreyaGalleryActions(asResult)}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {tab === "worker" && isAdmin && (
        <section className="panel settings worker-tab" aria-label="Diffusion worker">
          <div className="worker-layout">
            <aside className="worker-setup-panel" aria-label="Setup and connect">
              <div className="settings-block-head">
                <span className="label-with-help">
                  <strong>Setup</strong>
                  <HelpQ topic="help-worker" label="Worker setup" onOpen={openHelp} />
                </span>
              </div>
              <p className="hint">
                Local LoRAs / Local generate need a GPU worker on a host (
                <code>freya-local-worker</code>, default <code>0.0.0.0:{DEFAULT_WORKER_PORT}</code>
                ). Cloud Generate uses OpenRouter. Models dir: <code>FREYA_MODELS_DIR</code>{" "}
                (default <code>~/freya/models</code>).
              </p>

              <div className="worker-setup" aria-label="One-line host setup">
                <strong className="worker-connect-title">One-line host setup</strong>
                <p className="hint">
                  Copy a command onto the GPU machine. It installs/uses Docker, writes{" "}
                  <code>FREYA_WORKER_TOKEN</code> from your machine token, and starts{" "}
                  <code>freya-local-worker</code>. Generate a token first if the field below shows
                  a placeholder.
                </p>
                {!effectiveMachineToken() ? (
                  <p className="hint">
                    No machine token in this browser — use{" "}
                    <strong>Generate machine token</strong> (right), then copy again.
                  </p>
                ) : null}
                <label>
                  Linux / macOS
                  <textarea
                    className="worker-setup-cmd"
                    readOnly
                    rows={3}
                    value={linuxWorkerSetupCmd()}
                    spellCheck={false}
                  />
                </label>
                <div className="row settings-token-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || mock}
                    onClick={() => copyWorkerSetupCmd("linux")}
                    title="Copy Linux setup one-liner"
                  >
                    Copy Linux
                  </button>
                </div>
                <label>
                  Windows (PowerShell)
                  <textarea
                    className="worker-setup-cmd"
                    readOnly
                    rows={3}
                    value={windowsWorkerSetupCmd()}
                    spellCheck={false}
                  />
                </label>
                <div className="row settings-token-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || mock}
                    onClick={() => copyWorkerSetupCmd("windows")}
                    title="Copy Windows setup one-liner"
                  >
                    Copy Windows
                  </button>
                  {setupCmdCopyMsg ? <span className="hint">{setupCmdCopyMsg}</span> : null}
                </div>
              </div>

              <div className="worker-setup" aria-label="Worker image update">
                <strong className="worker-connect-title">Update worker image</strong>
                <p className="hint">
                  External GPU hosts: patch <code>FreyaDiffusionWorker</code>{" "}
                  <code>spec.image</code>, then run on that host (pulls tag from the CR). Studio
                  cannot restart a remote URL.
                </p>
                <label>
                  Linux / macOS
                  <textarea
                    className="worker-setup-cmd"
                    readOnly
                    rows={2}
                    value={linuxWorkerUpdateCmd()}
                    spellCheck={false}
                  />
                </label>
                <div className="row settings-token-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || mock}
                    onClick={() => copyWorkerUpdateCmd()}
                    title="Copy worker update one-liner"
                  >
                    Copy update
                  </button>
                </div>
              </div>

              <div className="worker-connect" aria-label="Connect options">
                <strong className="worker-connect-title">Connect</strong>
                <p className="hint">
                  After the worker is running, put its address in Host / Port (or Advanced full
                  URL), then <strong>Save worker</strong>:
                </p>
                <ul className="worker-setup-steps">
                  <li>
                    <strong>Host IP + port</strong> — usual from in-cluster Studio: this machine&apos;s
                    LAN IP, port <code>{DEFAULT_WORKER_PORT}</code>.
                  </li>
                  <li>
                    <strong>Localhost</strong> — API and worker on the same host →{" "}
                    <em>Use local defaults</em> (
                    <code>
                      {DEFAULT_WORKER_HOST}:{DEFAULT_WORKER_PORT}
                    </code>
                    ).
                  </li>
                  <li>
                    <strong>Full URL</strong> — Advanced → https / remote FQDN (e.g.{" "}
                    <code>https://vllm.dataknife.net</code>).
                  </li>
                </ul>
                <p className="hint">
                  SD / SDXL / Pony / Flux bases belong on the GPU worker — not on a remote text LLM
                  endpoint.
                </p>
              </div>
            </aside>

            <div className="worker-controls-panel" aria-label="Worker controls">
              <div className="settings-block-head">
                <span className="label-with-help">
                  <strong>Controls</strong>
                  <HelpQ topic="help-worker-token" label="Machine token" onOpen={openHelp} />
                </span>
              </div>

              <div className="settings-block worker-auth-block" aria-label="Machine API token">
                <div className="settings-block-head">
                  <strong>Machine API token</strong>
                  <span className={`key-on-file ${settings?.apiTokenConfigured ? "is-on" : ""}`}>
                    {settings?.apiTokenConfigured
                      ? studioToken
                        ? "Configured · in browser"
                        : "Configured"
                      : "Not required (local/dev)"}
                  </span>
                </div>
                <div className="row settings-token-actions">
                  <button
                    type="button"
                    className={`primary btn-save${saveFlash === "token" ? " is-saved" : ""}`}
                    disabled={busy || tokenBusy || mock}
                    onClick={generateApiToken}
                    title="Rotate machine token for MCP / workers"
                  >
                    {tokenBusy
                      ? "Generating…"
                      : saveFlash === "token"
                        ? "Saved ✓"
                        : "Generate machine token"}
                  </button>
                </div>
                {saveFlash === "token" && savedMsg ? (
                  <p className="save-toast" role="status">
                    {savedMsg}
                  </p>
                ) : null}
                {generatedToken && (
                  <div className="token-once">
                    <label>
                      New token (copy now — shown once)
                      <input type="text" readOnly value={generatedToken} autoComplete="off" />
                    </label>
                    <div className="row settings-token-actions">
                      <button type="button" className="ghost" onClick={copyGeneratedToken}>
                        Copy
                      </button>
                      {tokenCopyMsg && <span className="hint">{tokenCopyMsg}</span>}
                    </div>
                  </div>
                )}
              </div>

              <div className="worker-panel" aria-label="Diffusion worker status">
                <div className="worker-panel-head">
                  <span
                    className={`status-dot ${
                      workerStats?.reachable
                        ? "on"
                        : workerStats?.configured || composedWorkerUrl()
                          ? "warn"
                          : ""
                    }`}
                  />
                  <strong>Status</strong>
                  <span className="hint">
                    {mock
                      ? "mock stats"
                      : workerStats
                        ? [
                            workerStats.reachable
                              ? "reachable"
                              : workerStats.configured || composedWorkerUrl()
                                ? "unreachable"
                                : "not configured",
                            workerStats.runtime?.kind && workerStats.runtime.kind !== "none"
                              ? workerStats.runtime.kind
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : "—"}
                  </span>
                </div>

                <div className="row settings-token-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={applyLocalWorkerDefaults}
                  >
                    Use local defaults
                  </button>
                </div>

                {!useWorkerUrlOverride && (
                  <div className="worker-endpoint-row" aria-label="Worker host and port">
                    <label>
                      Host
                      <input
                        autoComplete="off"
                        placeholder={DEFAULT_WORKER_HOST}
                        value={workerHost}
                        onChange={(e) => setWorkerHost(e.target.value)}
                      />
                    </label>
                    <label className="worker-port-field">
                      Port
                      <input
                        autoComplete="off"
                        inputMode="numeric"
                        placeholder={DEFAULT_WORKER_PORT}
                        value={workerPort}
                        onChange={(e) => setWorkerPort(e.target.value)}
                      />
                    </label>
                  </div>
                )}
                <p className="hint">
                  <code>{composedWorkerUrl() || "(empty)"}</code>
                </p>

                <button
                  type="button"
                  className={`primary btn-save${saveFlash === "worker" ? " is-saved" : ""}`}
                  disabled={busy}
                  onClick={saveWorkerEndpoint}
                >
                  {saveFlash === "worker" ? "Saved ✓" : "Save worker"}
                </button>
                {saveFlash === "worker" && savedMsg ? (
                  <p className="save-toast" role="status">
                    {savedMsg}
                  </p>
                ) : savedMsg ? (
                  <p className="hint">{savedMsg}</p>
                ) : null}

                {(() => {
                  const vram = workerStats?.vram;
                  const used = vram?.usedMiB;
                  const total = vram?.totalMiB;
                  const pct =
                    typeof used === "number" && typeof total === "number" && total > 0
                      ? Math.min(100, Math.round((used / total) * 100))
                      : null;
                  const util = vram?.utilPercent;
                  const storage = workerStats?.storage;
                  return (
                    <div className="worker-meters">
                      <div className="worker-vram">
                        <div className="worker-vram-meta">
                          <span>VRAM</span>
                          <span>
                            {pct != null
                              ? `${used} / ${total} MiB (${pct}%)`
                              : mock
                                ? "— (mock)"
                                : "n/a"}
                            {typeof util === "number" ? ` · GPU ${util}%` : ""}
                          </span>
                        </div>
                        <div
                          className="worker-vram-bar"
                          role="progressbar"
                          aria-valuenow={pct ?? 0}
                          aria-valuemin={0}
                          aria-valuemax={100}
                        >
                          <div className="worker-vram-fill" style={{ width: `${pct ?? 0}%` }} />
                        </div>
                      </div>
                      <StorageMeter
                        label="Gallery PVC"
                        disk={storage?.gallery}
                        fallbackHint={mock ? "— (mock)" : "n/a"}
                      />
                      <StorageMeter
                        label="Models dir"
                        disk={storage?.models}
                        fallbackHint={
                          mock
                            ? "— (mock)"
                            : workerStats?.reachable
                              ? "n/a"
                              : "worker unreachable"
                        }
                      />
                      {(workerStats?.loras != null || workerStats?.checkpoints != null) && (
                        <p className="hint">
                          LoRAs {workerStats.loras ?? "—"} · checkpoints{" "}
                          {workerStats.checkpoints ?? "—"}
                          {workerStats.uptimeSec != null
                            ? ` · up ${workerStats.uptimeSec}s`
                            : ""}
                        </p>
                      )}
                      {workerStats?.modelLoaded?.model && (
                        <p className="hint">
                          Active base: {workerStats.modelLoaded.model}
                          {workerStats.modelLoaded.baseModel
                            ? ` (${workerStats.modelLoaded.baseModel})`
                            : ""}
                          {activeBaseEngineHint(workerStats.modelLoaded, workerStats)}
                        </p>
                      )}
                      {(() => {
                        const dirHint = modelsDirHint(workerStats);
                        return dirHint ? <p className="hint">{dirHint}</p> : null;
                      })()}
                    </div>
                  );
                })()}
                <WorkerBaseModelPanel
                  busy={busy || workerCtlBusy || mock}
                  hasWorker={hasWorker()}
                  api={api}
                  checkpoints={localCheckpoints}
                  active={{ model: activeBasePath, baseModel: localBaseFamily }}
                  onRefresh={() => refreshInstalledAssets({ quiet: true })}
                  onSaved={(msg) => setSavedMsg(msg)}
                  onError={(msg) => setError(msg)}
                />
                <div className="worker-controls">
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || workerCtlBusy || mock}
                    onClick={() => workerControl("start")}
                    title="Start local docker/systemd worker"
                  >
                    ▶ Start
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || workerCtlBusy || mock}
                    onClick={() => workerControl("stop")}
                    title="Stop local docker/systemd worker"
                  >
                    ■ Stop
                  </button>
                </div>
              </div>

              <details className="settings-advanced">
                <summary>Advanced</summary>
                <label>
                  <span className="settings-label-row">
                    Machine API token
                    {studioToken ? (
                      <span className="key-on-file is-on">In browser</span>
                    ) : null}
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder="Paste machine token"
                    value={studioToken}
                    onChange={(e) => setStudioToken(e.target.value)}
                  />
                </label>
                <div className="row settings-token-actions">
                  <button
                    type="button"
                    className={`ghost${saveFlash === "token" ? " is-saved" : ""}`}
                    disabled={busy || tokenBusy || mock}
                    onClick={applyStudioToken}
                    title="Save machine token in this browser"
                  >
                    Save token
                  </button>
                </div>
                <label className="settings-check">
                  <input
                    type="checkbox"
                    checked={useWorkerUrlOverride}
                    onChange={(e) => setUseWorkerUrlOverride(e.target.checked)}
                  />
                  Full worker URL
                </label>
                {useWorkerUrlOverride && (
                  <label>
                    Worker URL
                    <input
                      placeholder="https://vllm.dataknife.net"
                      value={workerUrlOverride}
                      onChange={(e) => setWorkerUrlOverride(e.target.value)}
                    />
                  </label>
                )}
              </details>
            </div>
          </div>
        </section>
      )}

      {tab === "metrics" && (
        <section className="panel settings metrics-panel" aria-label="OpenRouter metrics">
          <div className="settings-block-head">
            <span className="label-with-help">
              <strong>OpenRouter usage</strong>
              <HelpQ topic="help-metrics" label="Metrics" onOpen={openHelp} />
            </span>
            <button
              type="button"
              className="ghost"
              disabled={orMetricsBusy || busy}
              onClick={refreshOpenRouterMetrics}
            >
              {orMetricsBusy ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          {!settings?.openRouterConfigured ? (
            <p className="hint">
              Add an OpenRouter key in{" "}
              <button type="button" className="linkish" onClick={() => setTab("settings")}>
                Settings
              </button>
              .
            </p>
          ) : orMetricsBusy && !orMetrics ? (
            <p className="hint">Loading…</p>
          ) : orMetrics ? (
            <>
              {orMetrics.key ? (
                <div className="metrics-grid" aria-label="Per-key usage">
                  <div className="metric-card">
                    <span className="metric-label">Spend today</span>
                    <span className="metric-value">
                      {fmtUsd(orMetrics.key.usageDaily)}
                    </span>
                  </div>
                  <div className="metric-card">
                    <span className="metric-label">This week</span>
                    <span className="metric-value">
                      {fmtUsd(orMetrics.key.usageWeekly)}
                    </span>
                  </div>
                  <div className="metric-card">
                    <span className="metric-label">This month</span>
                    <span className="metric-value">
                      {fmtUsd(orMetrics.key.usageMonthly)}
                    </span>
                  </div>
                  <div className="metric-card">
                    <span className="metric-label">All-time (this key)</span>
                    <span className="metric-value">{fmtUsd(orMetrics.key.usage)}</span>
                  </div>
                  <div className="metric-card">
                    <span className="metric-label">Key limit remaining</span>
                    <span className="metric-value">
                      {orMetrics.key.limitRemaining == null
                        ? "Unlimited"
                        : fmtUsd(orMetrics.key.limitRemaining)}
                    </span>
                    {orMetrics.key.limit != null ? (
                      <span className="hint">
                        Cap {fmtUsd(orMetrics.key.limit)}
                        {orMetrics.key.limitReset ? ` · resets ${orMetrics.key.limitReset}` : ""}
                      </span>
                    ) : null}
                  </div>
                  {orMetrics.key.label ? (
                    <p className="hint metric-key-label">Key: {orMetrics.key.label}</p>
                  ) : null}
                </div>
              ) : (
                <p className="err">{orMetrics.keyError || "Could not load key usage."}</p>
              )}

              <div className="settings-block" aria-label="Account credits">
                <div className="settings-block-head">
                  <strong>Account credits</strong>
                </div>
                {orMetrics.credits ? (
                  <div className="metrics-grid">
                    <div className="metric-card">
                      <span className="metric-label">Remaining</span>
                      <span className="metric-value">
                        {fmtUsd(orMetrics.credits.remaining)}
                      </span>
                    </div>
                    <div className="metric-card">
                      <span className="metric-label">Purchased</span>
                      <span className="metric-value">
                        {fmtUsd(orMetrics.credits.totalCredits)}
                      </span>
                    </div>
                    <div className="metric-card">
                      <span className="metric-label">Used (lifetime)</span>
                      <span className="metric-value">
                        {fmtUsd(orMetrics.credits.totalUsage)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="hint">
                    {orMetrics.creditsError || "Needs an OpenRouter Management API key."}
                  </p>
                )}
              </div>

              {Array.isArray(orMetrics.notes) && orMetrics.notes.length > 0 ? (
                <ul className="metrics-notes hint">
                  {orMetrics.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : (
            <p className="hint">No metrics yet — hit Refresh.</p>
          )}
        </section>
      )}

      {tab === "settings" && isAdmin && (
        <section className="panel settings">
          <aside className="settings-disclaimer" role="note">
            You are liable for what you generate.{" "}
            <button type="button" className="linkish" onClick={() => setTab("guidelines")}>
              Guidelines
            </button>
          </aside>

          <label>
            <span className="settings-label-row">
              <span className="label-with-help">
                OpenRouter API key
                <HelpQ topic="help-keys" label="API keys" onOpen={openHelp} />
              </span>
              {settings?.openRouterConfigured ? (
                <span className="key-on-file is-on">Saved · configured</span>
              ) : (
                <span className="key-on-file">Not configured</span>
              )}
            </span>
            <span className="settings-key-row">
              <input
                type="password"
                autoComplete="off"
                placeholder={
                  settings?.openRouterConfigured
                    ? "••••••••••••  (on file — paste to replace)"
                    : "sk-or-…"
                }
                value={openrouterKey}
                onChange={(e) => setOpenrouterKey(e.target.value)}
              />
              {settings?.openRouterConfigured ? (
                <button
                  type="button"
                  className="ghost danger-ghost"
                  disabled={busy}
                  onClick={() => clearApiKey("openrouter")}
                >
                  Clear
                </button>
              ) : null}
            </span>
          </label>
          <label>
            <span className="settings-label-row">
              Civitai API key
              {settings?.civitaiConfigured ? (
                <span className="key-on-file is-on">Saved · configured</span>
              ) : (
                <span className="key-on-file">Not configured</span>
              )}
            </span>
            <span className="settings-key-row">
              <input
                type="password"
                autoComplete="off"
                placeholder={
                  settings?.civitaiConfigured
                    ? "••••••••••••  (on file — paste to replace)"
                    : "From civitai.com/user/account"
                }
                value={civitaiKey}
                onChange={(e) => setCivitaiKey(e.target.value)}
              />
              {settings?.civitaiConfigured ? (
                <button
                  type="button"
                  className="ghost danger-ghost"
                  disabled={busy}
                  onClick={() => clearApiKey("civitai")}
                >
                  Clear
                </button>
              ) : null}
            </span>
          </label>
          <label className="settings-check" style={{ marginTop: "-0.35rem" }}>
            <input
              type="checkbox"
              checked={allowNsfwLocal}
              onChange={(e) => setAllowNsfwLocal(e.target.checked)}
            />
            <span className="label-with-help">
              Show NSFW
              <HelpQ topic="help-nsfw" label="NSFW" onOpen={openHelp} />
            </span>
          </label>
          <label>
            <span className="label-with-help">
              Civitai search result cap
              <HelpQ topic="help-civitai" label="Civitai search" onOpen={openHelp} />
            </span>
            <input
              type="number"
              min={CIVITAI_SEARCH_LIMIT_MIN}
              max={CIVITAI_SEARCH_LIMIT_MAX}
              value={civitaiSearchLimit}
              onChange={(e) => {
                const next = persistCivitaiSearchLimit(e.target.value);
                setCivitaiSearchLimit(next);
              }}
              aria-label="Civitai search result cap"
            />
          </label>
          <p className="hint" style={{ marginTop: "-0.35rem" }}>
            Agent → Search stops loading after this many results (1–100, default 100). Stored as{" "}
            <code>{CIVITAI_SEARCH_LIMIT_KEY}</code>.
          </p>

          <div className="settings-block" aria-label="OpenRouter privacy">
            <div className="settings-block-head">
              <span className="label-with-help">
                <strong>Privacy</strong>
                <HelpQ topic="help-zdr" label="Privacy / ZDR" onOpen={openHelp} />
              </span>
            </div>
            <label>
              Data collection
              <select
                value={privacyDataCollection}
                onChange={(e) => setPrivacyDataCollection(e.target.value)}
              >
                <option value="allow">Allow</option>
                <option value="deny">Deny</option>
              </select>
            </label>
            <label className="settings-check">
              <input
                type="checkbox"
                checked={privacyZdr}
                onChange={(e) => setPrivacyZdr(e.target.checked)}
              />
              ZDR
            </label>
          </div>

          <div className="settings-block" aria-label="Instruction tone">
            <div className="settings-block-head">
              <span className="label-with-help">
                <strong>Tone</strong>
                <HelpQ topic="help-tone" label="Instruction tone" onOpen={openHelp} />
              </span>
            </div>
            <select
              aria-label="Tone"
              value={instructionTone}
              onChange={(e) => setInstructionTone(e.target.value)}
            >
              <option value="warm">Warm</option>
              <option value="direct">Direct</option>
              <option value="steerable">Steerable</option>
            </select>
          </div>

          <div className="settings-block" aria-label="System prompts">
            <div className="settings-block-head">
              <span className="label-with-help">
                <strong>System prompts</strong>
                <HelpQ topic="help-prompts" label="System prompts" onOpen={openHelp} />
              </span>
            </div>
            <select
              aria-label="System prompts"
              value={instructionMode}
              onChange={(e) => {
                const id = e.target.value;
                setInstructionMode(id);
                const row = instructions.find((i) => i.id === id);
                setInstructionDraft(row?.text || "");
              }}
            >
              {(instructions.length
                ? instructions
                : [
                    { id: "converse", label: "Converse (chat agent)" },
                    { id: "route", label: "Route (intent classifier)" },
                    { id: "chat", label: "Chat (assist)" },
                    { id: "plan", label: "Plan" },
                    { id: "suggest", label: "Suggest" },
                    { id: "session", label: "Session" },
                    { id: "prompt-prose", label: "Enhance — prose brief" },
                    { id: "prompt-sd", label: "Enhance — SD keywords" },
                  ]
              ).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label || i.id}
                  {i.overridden ? " · overridden" : ""}
                </option>
              ))}
            </select>
            <label>
              System instruction
              <textarea
                className="settings-prompt-textarea"
                rows={10}
                value={instructionDraft}
                onChange={(e) => setInstructionDraft(e.target.value)}
                spellCheck={false}
              />
            </label>
            <div className="settings-key-actions">
              <button
                type="button"
                className={`primary${saveFlash === "settings" ? " is-saved" : ""}`}
                disabled={instructionBusy || busy}
                onClick={saveInstructionPrompt}
              >
                {instructionBusy
                  ? "Saving…"
                  : saveFlash === "settings"
                    ? "Saved ✓"
                    : "Save prompt"}
              </button>
              <button
                type="button"
                disabled={instructionBusy || busy}
                onClick={resetInstructionPrompt}
              >
                Reset to default
              </button>
              {instructions.find((i) => i.id === instructionMode)?.overridden ? (
                <span className="hint">Custom</span>
              ) : (
                <span className="hint">Default</span>
              )}
            </div>
          </div>

          {saveFlash === "settings" && savedMsg ? (
            <p className="save-toast" role="status">
              {savedMsg}
            </p>
          ) : savedMsg && tab === "settings" ? (
            <p className="hint">{savedMsg}</p>
          ) : null}
        </section>
      )}

      {tab === "admin" && isAdmin && userAuthEnabled && (
        <section className="panel settings" aria-label="Admin users">
          <div className="settings-block">
            <div className="settings-block-head">
              <strong>Users</strong>
              <button type="button" className="ghost" disabled={adminUsersBusy} onClick={refreshAdminUsers}>
                Refresh
              </button>
            </div>
            <p className="hint">
              Authentik SSO creates users on first login. <code>lee</code> and <code>admin</code> are
              bootstrap admins. Admins manage models, worker, and API keys under Settings.
            </p>
            {adminUsersErr && <p className="err">{adminUsersErr}</p>}
            {adminUsersBusy && <p className="hint">Loading…</p>}
            <ul className="admin-user-list">
              {adminUsers.map((u) => (
                <li key={u.username} className="admin-user-row">
                  <span className="admin-user-name">
                    {u.displayName || u.username}
                    <span className="hint"> @{u.username}</span>
                  </span>
                  <select
                    value={u.role || "user"}
                    aria-label={`Role for ${u.username}`}
                    onChange={async (e) => {
                      const role = e.target.value;
                      try {
                        await api(`/v1/admin/users/${encodeURIComponent(u.username)}`, {
                          method: "PATCH",
                          body: JSON.stringify({ role }),
                        });
                        await refreshAdminUsers();
                      } catch (err) {
                        setAdminUsersErr(err.message || "Role update failed");
                      }
                    }}
                  >
                    <option value="user">user</option>
                    <option value="admin">admin</option>
                  </select>
                  {u.username !== "lee" && u.username !== "admin" ? (
                    <button
                      type="button"
                      className="ghost danger-ghost"
                      onClick={async () => {
                        try {
                          await api(`/v1/admin/users/${encodeURIComponent(u.username)}`, {
                            method: "DELETE",
                          });
                          await refreshAdminUsers();
                        } catch (err) {
                          setAdminUsersErr(err.message || "Delete failed");
                        }
                      }}
                    >
                      Remove
                    </button>
                  ) : (
                    <span className="hint">bootstrap</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {tab === "models" && isAdmin && (
        <section className="panel settings" aria-label="Models">
          <div className="settings-block" aria-label="Composer defaults">
            <div className="settings-block-head">
              <span className="label-with-help">
                <strong>Composer defaults</strong>
                <HelpQ topic="help-composer" label="Composer defaults" onOpen={openHelp} />
              </span>
            </div>
            <label>
              Agent
              <select
                value={agentMenuValue}
                onChange={(e) => changeAgentModel(e.target.value)}
              >
                {agentOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label || m.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Image
              <select
                value={imageMenuValue}
                onChange={(e) => changeImageModel(e.target.value)}
              >
                {imageOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label || m.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Video
              <select
                value={videoMenuValue}
                onChange={(e) => changeVideoModel(e.target.value)}
              >
                {(videoOptions.length
                  ? videoOptions
                  : [{ id: AUTO_VIDEO.id, label: AUTO_VIDEO.label || "Auto" }]
                ).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label || m.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Router
              <select
                value={routerMenuValue}
                onChange={(e) => changeRouterModel(e.target.value)}
              >
                {routerOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label || m.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="label-with-help">
                Backend
                <HelpQ topic="help-backend" label="Cloud | Local" onOpen={openHelp} />
              </span>
              <select
                value={generateBackend}
                onChange={(e) => changeGenerateBackend(e.target.value)}
              >
                <option value="cloud">Cloud</option>
                <option value="local" disabled={!localBackendOk}>
                  Local
                </option>
              </select>
            </label>
          </div>

          <div className="settings-block" aria-label="Auto fallbacks">
            <div className="settings-block-head">
              <span className="label-with-help">
                <strong>Auto fallbacks</strong>
                <HelpQ topic="help-auto" label="Auto fallbacks" onOpen={openHelp} />
              </span>
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={() =>
                  setAutoFallbacks((prev) =>
                    normalizeAutoFallbacks({
                      ...EMPTY_AUTO_FALLBACKS,
                      costTier: prev.costTier || "medium",
                    }),
                  )
                }
              >
                Reset
              </button>
            </div>
            {[
              ["agent", "Agent"],
              ["agentZdr", "Agent (ZDR)"],
              ["image", "Image"],
              ["imageZdr", "Image (ZDR)"],
              ["video", "Video"],
              ["videoZdr", "Video (ZDR)"],
              ["router", "Router"],
            ].map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="text"
                  list={`auto-fb-${key}`}
                  placeholder="Built-in (blank)"
                  value={autoFallbacks[key] || ""}
                  onChange={(e) =>
                    setAutoFallbacks((prev) =>
                      normalizeAutoFallbacks({ ...prev, [key]: e.target.value }),
                    )
                  }
                  spellCheck={false}
                />
                <datalist id={`auto-fb-${key}`}>
                  {(key.startsWith("image")
                    ? imageOptions
                    : key.startsWith("video")
                      ? videoOptions
                      : agentOptions
                  )
                    .filter((m) => m.id && m.id !== AUTO_AGENT.id && m.id !== AUTO_IMAGE.id && m.id !== AUTO_VIDEO.id && m.id !== AUTO_ROUTER.id)
                    .slice(0, 40)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label || m.id}
                      </option>
                    ))}
                </datalist>
              </label>
            ))}
          </div>

          <div className="settings-block" aria-label="Catalog alignment">
            <div className="settings-block-head">
              <span className="label-with-help">
                <strong>Alignment</strong>
                <HelpQ topic="help-alignment" label="Catalog alignment" onOpen={openHelp} />
              </span>
            </div>
            <label>
              Preference
              <select
                value={modelAlignment}
                onChange={(e) => setModelAlignment(e.target.value)}
              >
                <option value="balanced">Balanced</option>
                <option value="safety">Safety</option>
                <option value="uncensored">Uncensored</option>
              </select>
            </label>
          </div>

          <div className="settings-block" aria-label="Chat providers">
            <div className="settings-block-head">
              <span className="label-with-help">
                <strong>Chat providers</strong>
                <HelpQ topic="help-providers" label="Chat providers" onOpen={openHelp} />
              </span>
              {(() => {
                const total = chatProviderAvailable.length;
                const on = chatProviderAvailable.filter((s) =>
                  chatProviderIsChecked(s, chatProviders),
                ).length;
                return (
                  <span className="hint">
                    {total ? `${on} / ${total}` : "—"}
                  </span>
                );
              })()}
            </div>
            <div className="chat-provider-toolbar">
              <input
                type="search"
                placeholder="Search vendors…"
                value={chatProviderSearch}
                onChange={(e) => setChatProviderSearch(e.target.value)}
                aria-label="Search chat providers"
              />
              <span className="settings-token-actions">
                <button
                  type="button"
                  className="ghost"
                  disabled={!chatProviderAvailable.length || busy}
                  onClick={() => setChatProviders(chatProvidersSelectAll(chatProviderAvailable, true))}
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={!chatProviderAvailable.length || busy}
                  onClick={() => setChatProviders(chatProvidersSelectAll(chatProviderAvailable, false))}
                >
                  Select none
                </button>
              </span>
            </div>
            <div className="chat-provider-list" role="group" aria-label="Vendor checkboxes">
              {chatProviderAvailable.length === 0 ? (
                <span className="hint">No vendors yet.</span>
              ) : (
                chatProviderAvailable
                  .filter((slug) => {
                    const q = chatProviderSearch.trim().toLowerCase();
                    if (!q) return true;
                    return slug.includes(q);
                  })
                  .map((slug) => {
                    const checked = chatProviderIsChecked(slug, chatProviders);
                    return (
                      <label key={slug} className="settings-check chat-provider-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setChatProviders(
                              chatProvidersAfterToggle(
                                chatProviderAvailable,
                                chatProviders,
                                slug,
                                e.target.checked,
                              ),
                            )
                          }
                        />
                        <span>{slug}</span>
                      </label>
                    );
                  })
              )}
            </div>
            {chatProviders.legacyOnly?.length ? (
              <span className="hint warn-hint">
                Legacy allowlist: {chatProviders.legacyOnly.join(", ")}
              </span>
            ) : null}
          </div>

          {modelsCatalogReady ? (
            <p className="hint">
              Agent {Math.max(0, agentModels.length - 1)} · Image{" "}
              {Math.max(0, imageModels.length - 1)} · Router{" "}
              {Math.max(0, routerModels.length - 1)} · Video{" "}
              {videoModels.length > 0 ? videoModels.length : "—"}
            </p>
          ) : (
            <p className="hint">{MODELS_API_HINT}</p>
          )}
          <button
            type="button"
            className={`primary btn-save${saveFlash === "models" ? " is-saved" : ""}`}
            disabled={busy}
            onClick={saveSettings}
          >
            {saveFlash === "models" || saveFlash === "settings" ? "Saved ✓" : "Save models"}
          </button>
          {(saveFlash === "models" || saveFlash === "settings") && savedMsg ? (
            <p className="save-toast" role="status">
              {savedMsg}
            </p>
          ) : null}
        </section>
      )}

      {tab === "help" && (
        <section className="panel settings help-panel" aria-label="Help">
          <h2 className="help-heading">Help</h2>
          <p className="help-lead">
            Short notes for Studio controls. Open a section from any <span className="help-q-inline">?</span>{" "}
            button, or jump below.
          </p>
          <nav className="help-toc" aria-label="Help sections">
            {[
              ["help-overview", "Overview"],
              ["help-civitai", "Civitai"],
              ["help-civitai-downloads", "Downloads"],
              ["help-worker", "Worker"],
              ["help-worker-token", "Machine token"],
              ["help-keys", "API keys"],
              ["help-nsfw", "NSFW"],
              ["help-zdr", "Privacy / ZDR"],
              ["help-tone", "Tone"],
              ["help-prompts", "System prompts"],
              ["help-composer", "Composer"],
              ["help-backend", "Cloud | Local"],
              ["help-cost", "Cost"],
              ["help-auto", "Auto fallbacks"],
              ["help-alignment", "Alignment"],
              ["help-providers", "Chat providers"],
              ["help-metrics", "Metrics"],
              ["help-modes", "Plan / Auto / YOLO"],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="linkish"
                onClick={() => openHelp(id)}
              >
                {label}
              </button>
            ))}
          </nav>

          <HelpSection id="help-overview" title="Overview" active={helpFocus === "help-overview"}>
            <p>
              Chat on the left. Tabs are Agent, Gallery, Metrics, Help, Guidelines, Models, Worker,
              and Settings. Cloud Generate needs an OpenRouter key. Local LoRAs and Local generate
              need a diffusion worker. There is no separate worker enable switch — use Cloud | Local
              and Worker start/stop.
            </p>
            <p>
              Keys and Privacy live under Settings. Model pickers, Auto fallbacks, and chat vendors
              live under Models.
            </p>
          </HelpSection>

          <HelpSection id="help-civitai" title="Civitai" active={helpFocus === "help-civitai"}>
            <p>
              <strong>Search</strong> finds LoRAs, checkpoints, and the other types (LoCon/LyCORIS,
              DoRA, embeddings, VAE) — needs a Civitai API key. Civitai has no separate LyCORIS type
              (those models are <code>LoCon</code>).{" "}
              <strong>★ Favorite</strong> is a persistent library in this browser, with a tab per
              type: LORA, LoCon, DoRA, LyCORIS, Checkpoint, TextualInversion, VAE, and Images for
              community gallery favorites.{" "}
              <strong>Pin</strong> on a suggestion installs the LoRA if it is not on the worker,
              then pins it, and installs or selects the matching base. A plain download does not
              pin. Checkpoints are a base, not a session pin.
            </p>
            <p>
              <strong>Installed</strong> shows assets already on the worker disk as clickable cards
              (same style as Favorites) — open a card for details, pin (adapters only), delete, or
              set base.
            </p>
            <p>
              Lookups open on <strong>Agent</strong> as a scrollable table: installed matches
              first, then other Civitai hits, one asset per row, Installed-sized thumbs. Chat
              keeps the prompt and the reply. The route line and tool calls, including errors,
              stay behind a collapsed line.
            </p>
          </HelpSection>

          <HelpSection id="help-civitai-downloads" title="Downloads" active={helpFocus === "help-civitai-downloads"}>
            <p>
              Background install queue on the worker (up to a few downloads in parallel). Progress
              shows bytes / %. Cancel applies to queued or in-flight jobs. <strong>Clear</strong>{" "}
              removes finished jobs (succeeded / failed / cancelled) from the list only — it does
              not delete files or cancel active downloads.
            </p>
          </HelpSection>

          <HelpSection id="help-worker" title="Worker" active={helpFocus === "help-worker"}>
            <p>
              Primary setup lives on the <strong>Worker</strong> tab: one-line Linux/Windows host
              scripts (machine token included), then Host/Port → Save worker. Short reminder: GPU
              process is <code>freya-local-worker</code> (default port {DEFAULT_WORKER_PORT}); Studio
              is usually in-cluster and reaches it by URL (
              <code>FreyaDiffusionWorker</code> <code>externalEndpoint</code>).
              New engine images: patch <code>spec.image</code>, then{" "}
              <code>update-local-worker.sh --from-cr</code> on the GPU host.
            </p>
          </HelpSection>

          <HelpSection id="help-worker-token" title="Machine API token" active={helpFocus === "help-worker-token"}>
            <p>
              Service token for MCP / workers (not human sign-in). Generate rotates the token; copy
              it once. Advanced → paste / Save token stores it in this browser for recovery.
            </p>
          </HelpSection>

          <HelpSection id="help-keys" title="API keys" active={helpFocus === "help-keys"}>
            <p>
              Keys stay on the Freya API (or Kubernetes Secrets). After save they are never shown
              back in full — empty field + “configured” badge means still on file. OpenRouter alone
              is enough for cloud Generate. Civitai is for search / install.
            </p>
            {mock ? (
              <p>Mock mode: any non-empty value counts as configured.</p>
            ) : null}
          </HelpSection>

          <HelpSection id="help-nsfw" title="Show NSFW local assets" active={helpFocus === "help-nsfw"}>
            <p>
              When off, Freya hides NSFW-looking local and Civitai results by name / API flag. Turn
              on to show them in Studio lists.
            </p>
          </HelpSection>

          <HelpSection id="help-zdr" title="Privacy / ZDR" active={helpFocus === "help-zdr"}>
            <p>
              <strong>ZDR</strong> asks OpenRouter for zero-data-retention routes on Freya requests
              (<code>provider.zdr</code>). Account-wide ZDR at{" "}
              <a href="https://openrouter.ai/settings/privacy" target="_blank" rel="noreferrer">
                openrouter.ai/settings/privacy
              </a>{" "}
              still applies — Freya can only tighten routing, not loosen it.
            </p>
            <p>
              With ZDR on, Image / Video pickers filter to ZDR-capable models and Auto prefers
              Google media models. Many Flux / Seedream endpoints have no ZDR route and fail with a
              clear error instead of a silent dead-end.
            </p>
            <p>
              <strong>Data collection</strong> — Allow (providers may store/train) or Deny (only
              no-collection endpoints).
            </p>
          </HelpSection>

          <HelpSection id="help-tone" title="Instruction tone" active={helpFocus === "help-tone"}>
            <p>
              Appends a tone hint after pack / custom system prompts: Warm (default), Direct
              (concise), or Steerable (low-refusal creative).
            </p>
          </HelpSection>

          <HelpSection id="help-prompts" title="System prompts" active={helpFocus === "help-prompts"}>
            <p>
              Override Freya pack instructions (<code>packs/instructions/*.txt</code>).{" "}
              <strong>Route</strong> classifies chat/picture/gif/video and Auto models;{" "}
              <strong>Converse</strong> is the chat agent (tools, Installed-first LoRAs,
              Plan/Auto/YOLO). Empty override uses the shipped default. Tone still appends after
              the text. Reset clears the override.
            </p>
          </HelpSection>

          <HelpSection id="help-composer" title="Composer defaults" active={helpFocus === "help-composer"}>
            <p>
              Pins for Agent / Image / Video / Router. <strong>Auto</strong> is Freya’s internal
              router: it picks a concrete model for that job. If it fails, the cost / privacy /
              alignment fallback is used. The $ button on the prompt bar opens Cost (Low /
              Medium / High / Max) and is the same saved preference Auto uses. <strong>OpenRouter router (upstream)</strong> is{" "}
              <code>openrouter/auto</code> — only when you select that row, not when you pick Auto.
            </p>
          </HelpSection>

          <HelpSection id="help-cost" title="Cost" active={helpFocus === "help-cost"}>
            <p>
              The $ button on the prompt bar opens Low, Medium, High, or Max and chooses which
              built-in model the internal router and Auto fallbacks use. Medium is the default.
              The choice is the saved cost preference. Privacy (ZDR / data collection) and
              Alignment still change the set. A filled Auto fallback box on the Models tab
              overrides that one cell.
            </p>
          </HelpSection>

          <HelpSection id="help-backend" title="Cloud | Local" active={helpFocus === "help-backend"}>
            <p>
              Same switch as the composer bar (stored in this browser). Cloud = OpenRouter. Local =
              GPU worker (needs a reachable worker URL).
            </p>
          </HelpSection>

          <HelpSection id="help-auto" title="Auto fallbacks" active={helpFocus === "help-auto"}>
            <p>
              Concrete models when Agent / Image / Video / Router are Auto and the internal router
              does not suggest one. Leave blank to use the built-in set for the current cost tier,
              privacy, and alignment. ZDR rows apply when ZDR or deny-collection is on. Do not put
              openrouter/auto here — that id is only the explicit upstream picker option.
            </p>
          </HelpSection>

          <HelpSection id="help-alignment" title="Catalog alignment" active={helpFocus === "help-alignment"}>
            <p>
              Freya-side filter on <code>/v1/models</code> (OpenRouter moderation flags + name
              heuristics): Balanced (full list), Safety (moderated / major vendors), or Uncensored
              (prefer low-moderation). Also steers blank Auto fallbacks.
            </p>
          </HelpSection>

          <HelpSection id="help-providers" title="Chat providers" active={helpFocus === "help-providers"}>
            <p>
              Checked vendors appear in the Agent / Router picker. Unchecked are hidden. New vendors
              from OpenRouter default to checked (opt-out).
            </p>
          </HelpSection>

          <HelpSection id="help-metrics" title="OpenRouter metrics" active={helpFocus === "help-metrics"}>
            <p>
              Per-key spend from Freya’s completion key. Account credits need an OpenRouter
              Management API key — see{" "}
              <a
                href="https://openrouter.ai/docs/guides/overview/auth/management-api-keys"
                target="_blank"
                rel="noreferrer"
              >
                Management keys
              </a>
              .
            </p>
          </HelpSection>

          <HelpSection id="help-modes" title="Plan / Auto / YOLO" active={helpFocus === "help-modes"}>
            <p>
              <strong>Plan</strong> — Freya proposes tool calls; confirm before they run.{" "}
              <strong>Auto</strong> — interviews when the draft is incomplete; runs when ready;
              asks when installs are ambiguous. <strong>YOLO</strong> — same draft judgment
              (still interviews when incomplete); when enough context, runs installs/generates
              freely with no Confirm and no multi-install pause. For character likeness, Freya
              prefers Installed base+LoRA combos before Civitai.
            </p>
          </HelpSection>
        </section>
      )}

      {tab === "guidelines" && (
        <section className="panel settings guidelines-panel" aria-label="User guidelines">
          <h2 className="guidelines-heading">Guidelines</h2>
          <p className="guidelines-lead">
            Freya is yours to run — with that comes responsibility for prompts, downloads, and
            anything you publish.
          </p>
          <GuidelinesBody />
          {!guidelinesAcked ? (
            <div className="login-actions">
              <button type="button" className="primary" onClick={acceptGuidelines}>
                Accept &amp; acknowledge
              </button>
            </div>
          ) : (
            <p className="hint">Acknowledged in this browser.</p>
          )}
        </section>
      )}
        </section>
      </div>
      </div>

      {civitaiDetail && detailModel && (
        <div
          className="civitai-modal-backdrop"
          role="presentation"
          onClick={closeCivitaiDetail}
        >
          <div
            className="civitai-modal community-image-modal civitai-asset-modal"
            role="dialog"
            aria-modal="true"
            aria-label={detailModel.name || "Civitai asset"}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="civitai-modal-head">
              <div>
                <span className="lora-type-badge">{detailModel.modelType || "Asset"}</span>
                <h3>{detailModel.name}</h3>
                <p className="hint">
                  {[detailModel.creator && `by ${detailModel.creator}`, detailModel.baseModel, detailModel.versionName]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="row lora-card-actions agent-gallery-actions">
                {renderCivitaiDetailActions()}
                <button type="button" className="ghost" onClick={closeCivitaiDetail}>
                  Close
                </button>
              </div>
            </div>
            <div className="civitai-asset-modal-main">
              <div className="civitai-modal-gallery">
                {detailImageItems.length > 0 ? (
                  <>
                    <CommunityMedia
                      item={
                        detailImageItems[Math.min(detailImageIdx, detailImageItems.length - 1)]
                      }
                      variant="modal"
                      alt=""
                    />
                    {detailImageItems.length > 1 && (
                      <div className="row civitai-modal-thumbs">
                        {detailImageItems.map((media, i) => (
                          <button
                            key={`${i}-${media.url}`}
                            type="button"
                            className={i === detailImageIdx ? "primary" : "ghost"}
                            onClick={() => setDetailImageIdx(i)}
                          >
                            <CommunityMedia item={media} variant="tile" alt="" />
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="lora-card-thumb-fallback">No preview</div>
                )}
              </div>
              <div className="civitai-modal-body">
                {(civitaiDetailBusy || civitaiDetail.loading) && (
                  <p className="hint">Loading details…</p>
                )}
                {civitaiDetail.error && <p className="hint">{civitaiDetail.error}</p>}
                {detailModel.needsBase && (
                  <p className="civitai-needs-base">{detailModel.needsBase}</p>
                )}
                {detailModel.description && <p>{detailModel.description}</p>}
                {(detailModel.trainedWords?.length || detailModel.triggerWord) && (
                  <p className="hint">
                    Triggers:{" "}
                    {(detailModel.trainedWords?.length
                      ? detailModel.trainedWords
                      : [detailModel.triggerWord]
                    ).filter(Boolean).join(" · ")}
                  </p>
                )}
                {(detailModel.stats || detailModel.downloadCount != null) && (
                  <p className="hint">
                    {[
                      formatStat(detailModel.stats?.downloadCount ?? detailModel.downloadCount) &&
                        `${formatStat(detailModel.stats?.downloadCount ?? detailModel.downloadCount)} downloads`,
                      formatStat(detailModel.stats?.thumbsUpCount ?? detailModel.thumbsUp) &&
                        `${formatStat(detailModel.stats?.thumbsUpCount ?? detailModel.thumbsUp)} likes`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                {detailVersions.length > 0 && (
                  <div className="civitai-variant-picks" aria-label="Version and file">
                    <label>
                      Version
                      <select
                        value={detailSelectedVersion?.id ?? detailModel.versionId ?? ""}
                        onChange={(e) => {
                          const vid = Number(e.target.value);
                          const ver =
                            detailVersions.find((v) => String(v.id) === String(vid)) ||
                            detailVersions[0];
                          const primary = pickPrimaryCivitaiFile(ver?.files || []);
                          selectCivitaiVariant(vid, primary?.id);
                        }}
                      >
                        {detailVersions.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                            {v.baseModel ? ` · ${v.baseModel}` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    {detailFiles.length > 0 && (
                      <label>
                        File
                        <select
                          value={detailModel.fileId ?? pickPrimaryCivitaiFile(detailFiles)?.id ?? ""}
                          onChange={(e) => {
                            const fid = Number(e.target.value);
                            selectCivitaiVariant(
                              detailSelectedVersion?.id ?? detailModel.versionId,
                              fid,
                            );
                          }}
                        >
                          {detailFiles.map((f) => {
                            const size = formatCivitaiFileSize(f);
                            const fmt = f.format || f.type || "";
                            return (
                              <option key={f.id ?? f.name} value={f.id}>
                                {[f.name || "file", fmt, f.primary ? "primary" : "", size]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </option>
                            );
                          })}
                        </select>
                      </label>
                    )}
                    {(detailModel.fileName || detailModel.fileFormat) && (
                      <p className="hint">
                        Installs as{" "}
                        <code>{destPathForAsset(detailModel)}</code>
                      </p>
                    )}
                  </div>
                )}
                {(civitaiDetail.localOnly || detailModel.localAsset || detailModel.path) && (
                  <p className="hint">
                    {[
                      detailModel.path && `Path: ${detailModel.path}`,
                      detailModel.baseModel && `Base: ${detailModel.baseModel}`,
                      detailModel.sizeBytes != null && `Size: ${formatBytes(detailModel.sizeBytes)}`,
                      detailModel.kind && `Kind: ${detailModel.kind}`,
                      detailModel.modelId != null && `Civitai model: ${detailModel.modelId}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                {(detailModel.needsBase || detailModel.baseModel) && (
                  <p className="hint">
                    {detailModel.needsBase ||
                      `LoRA base family: ${detailModel.baseModel}. Install a matching checkpoint to checkpoints/ on the local worker, then set it as active base on the Worker tab.`}
                  </p>
                )}
                {detailSuggestions.length > 0 && (
                  <div className="civitai-related">
                    <h4>
                      {detailSuggestionsAreRecommended
                        ? "Recommended base checkpoint"
                        : "Needs checkpoint / related"}
                    </h4>
                    <p className="hint">
                      {detailSuggestionsAreRecommended
                        ? "Civitai lists these checkpoints for this version. Install one, then set it as the active base."
                        : "Civitai does not expose a hard dependency graph — Freya suggests popular checkpoints for this base family so you can install and set one as active base. Install puts weights under FREYA_MODELS_DIR (game drive / PVC); set active base after."}
                    </p>
                    <div className="lora-row">
                      {detailSuggestions.map((rel) => {
                        const card = rel?.model || rel;
                        return renderLoraCard(
                          {
                            ...card,
                            _relationNote: rel?.note || rel?.relation,
                          },
                          { compact: true },
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Settings panel: list worker checkpoints + set active base for LoRA-compatible gens.
 * Checkpoint rows come from the parent refresh so install/delete update this select
 * without a second mount-only fetch.
 */
function WorkerBaseModelPanel({
  busy,
  hasWorker,
  api,
  checkpoints,
  active,
  onRefresh,
  onSaved,
  onError,
}) {
  const [catalog, setCatalog] = useState([]);
  const [selected, setSelected] = useState(active?.model || "");
  const [loading, setLoading] = useState(false);
  const activeModel = typeof active?.model === "string" ? active.model : "";
  const prevActiveRef = useRef(activeModel);

  useEffect(() => {
    if (!hasWorker) {
      setCatalog([]);
      return undefined;
    }
    let cancelled = false;
    api("/v1/base-models", { cache: "no-store" })
      .catch(() => ({ items: [] }))
      .then((models) => {
        if (!cancelled) setCatalog(Array.isArray(models?.items) ? models.items : []);
      });
    return () => {
      cancelled = true;
    };
  }, [hasWorker, api]);

  useEffect(() => {
    const activeChanged = prevActiveRef.current !== activeModel;
    prevActiveRef.current = activeModel;
    setSelected((prev) => {
      const paths = (checkpoints || []).map((c) => c.path);
      if (activeChanged && activeModel) return activeModel;
      if (prev && paths.includes(prev)) return prev;
      if (activeModel) return activeModel;
      return "";
    });
  }, [checkpoints, activeModel]);

  const refresh = async () => {
    setLoading(true);
    try {
      await onRefresh?.();
    } catch (e) {
      onError?.(e.message);
    } finally {
      setLoading(false);
    }
  };

  const setBase = async () => {
    if (!selected.trim()) return;
    setLoading(true);
    try {
      const match = (checkpoints || []).find((c) => c.path === selected);
      const catalogHit = catalog.find((c) => c.suggestedModel === selected);
      const body = {
        model: selected.trim(),
        baseModel: match?.baseModel || catalogHit?.baseModel || undefined,
      };
      const res = await api("/v1/worker/base-model", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      if (res?.model) setSelected(res.model);
      onSaved?.(`Active base set to ${res?.model || selected}`);
      await onRefresh?.();
    } catch (e) {
      onError?.(e.message);
    } finally {
      setLoading(false);
    }
  };

  if (!hasWorker) {
    return <p className="hint">Connect a worker to set a base checkpoint.</p>;
  }

  const checkpointRows = checkpoints || [];
  const options = [
    ...checkpointRows.map((c) => ({
      value: c.path,
      label: `${c.name || c.id}${c.baseModel ? ` (${c.baseModel})` : ""}`,
    })),
    ...catalog
      .filter((c) => !checkpointRows.some((x) => x.path === c.suggestedModel))
      .map((c) => ({
        value: c.suggestedModel,
        label: `${c.baseModel} hint → ${c.suggestedModel}`,
      })),
  ];

  return (
    <div className="worker-base-panel">
      <div className="worker-vram-meta">
        <span>Base checkpoint</span>
        <button type="button" className="ghost" disabled={busy || loading} onClick={refresh}>
          Refresh
        </button>
      </div>
      <div className="worker-base-row">
        <select
          value={selected}
          disabled={busy || loading || options.length === 0}
          onChange={(e) => setSelected(e.target.value)}
        >
          {options.length === 0 ? (
            <option value="">No checkpoints yet — install from Civitai</option>
          ) : (
            options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))
          )}
        </select>
        <button type="button" className="ghost" disabled={busy || loading || !selected} onClick={setBase}>
          Set active
        </button>
      </div>
      {active?.model && (
        <p className="hint">
          Current: {active.model}
          {active.baseModel ? ` · ${active.baseModel}` : ""}
        </p>
      )}
    </div>
  );
}
