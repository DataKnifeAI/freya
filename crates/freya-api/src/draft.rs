//! Session Generate Draft — interview / direct generate / iterate readiness.
//!
//! See Project plan `docs/freya-agent-flow.md` (Agent Store). Product rule: draft
//! prompt stays everyday NL; Freya does not teach SD tag recipes in interview.

use crate::genmeta::{self, GenPatch};
use crate::router::{self, DirectMedia};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Agent flow for one user turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Flow {
    Interview,
    Generate,
    Iterate,
}

impl Flow {
    pub fn as_str(self) -> &'static str {
        match self {
            Flow::Interview => "interview",
            Flow::Generate => "generate",
            Flow::Iterate => "iterate",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "interview" => Some(Flow::Interview),
            "generate" | "direct" | "ready" => Some(Flow::Generate),
            "iterate" | "refine" => Some(Flow::Iterate),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DraftMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sampler: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cfg: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_skip: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quantity: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftLora {
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default = "one")]
    pub scale: f64,
}

fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DraftInterview {
    #[serde(default)]
    pub answered: Vec<String>,
    #[serde(default)]
    pub pending: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// Session-scoped generate draft (the Freya “generate syntax”).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateDraft {
    #[serde(default = "idle_status")]
    pub status: String,
    #[serde(default = "picture_modality")]
    pub modality: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enhance: Option<String>,
    #[serde(default)]
    pub meta: DraftMeta,
    #[serde(default)]
    pub loras: Vec<DraftLora>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_ref: Option<String>,
    #[serde(default = "auto_backend")]
    pub backend: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_artifact_id: Option<String>,
    #[serde(default)]
    pub interview: DraftInterview,
}

fn idle_status() -> String {
    "idle".into()
}
fn picture_modality() -> String {
    "picture".into()
}
fn auto_backend() -> String {
    "auto".into()
}

impl Default for GenerateDraft {
    fn default() -> Self {
        Self {
            status: idle_status(),
            modality: picture_modality(),
            prompt: String::new(),
            enhance: None,
            meta: DraftMeta::default(),
            loras: Vec::new(),
            base_model: None,
            style_ref: None,
            backend: auto_backend(),
            last_artifact_id: None,
            interview: DraftInterview::default(),
        }
    }
}

impl GenerateDraft {
    pub fn from_value(v: Option<&Value>) -> Self {
        v.and_then(|x| serde_json::from_value::<GenerateDraft>(x.clone()).ok())
            .unwrap_or_default()
    }

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(json!({}))
    }

    pub fn has_scene(&self) -> bool {
        let p = self.prompt.trim();
        !p.is_empty()
            && (looks_like_scene_brief(p) || ready_syntax(p) || p.split_whitespace().count() >= 8)
    }

    pub fn has_prior_generate(&self) -> bool {
        self.last_artifact_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some()
            || (self.has_scene() && matches!(self.status.as_str(), "ready" | "generating" | "idle"))
    }

    /// Explicit ready from interview / assemble — not post-generate `idle`.
    pub fn is_ready_status(&self) -> bool {
        self.status == "ready" && self.interview.pending.is_empty()
    }

    /// Prior image exists; a bare ack must not re-render.
    pub fn has_last_artifact(&self) -> bool {
        self.last_artifact_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some()
    }
}

/// Parsed converse JSON extras.
#[derive(Debug, Clone, Default)]
pub struct ConversePlan {
    pub reply: String,
    pub flow: Option<Flow>,
    pub draft_patch: Option<Value>,
    pub actions: Vec<(String, Value)>,
}

pub fn wants_generate_anyway(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    const KEYS: &[&str] = &[
        "generate anyway",
        "just generate",
        "generate now",
        "go ahead and generate",
        "that's enough",
        "thats enough",
        "enough — generate",
        "enough, generate",
        "skip the questions",
        "no more questions",
        "render it now",
        "make it now",
    ];
    KEYS.iter().any(|k| m.contains(k))
}

/// Ready-syntax: SD tags, fenced/quoted prompt, or long ready scene with render intent.
pub fn ready_syntax(message: &str) -> bool {
    let t = message.trim();
    if t.is_empty() {
        return false;
    }
    let lower = t.to_ascii_lowercase();
    if router::message_is_chat_not_media(t) && !wants_generate_anyway(t) {
        return false;
    }
    if router::looks_like_tag_prompt(&lower) {
        return true;
    }
    if lower.starts_with("prompt:") || lower.contains("```") {
        return true;
    }
    // Quoted multi-line or long quoted brief.
    if (t.starts_with('"') && t.ends_with('"') && t.len() > 40)
        || (t.starts_with('\'') && t.ends_with('\'') && t.len() > 40)
    {
        return true;
    }
    matches!(
        router::direct_media_ask(t),
        DirectMedia::Picture | DirectMedia::Series | DirectMedia::Gif | DirectMedia::Video
    )
}

pub fn looks_like_scene_brief(message: &str) -> bool {
    let t = message.trim();
    if t.is_empty() || router::message_is_chat_not_media(t) {
        return false;
    }
    let lower = t.to_ascii_lowercase();
    // "help me make a …" is still incomplete intent, not a renderable brief.
    if lower.starts_with("help me ")
        || lower.starts_with("help us ")
        || lower.starts_with("i want help")
        || lower.starts_with("can you help")
    {
        return false;
    }
    if router::looks_like_tag_prompt(&lower) {
        return true;
    }
    let words = lower.split_whitespace().count();
    if words < 8 {
        return false;
    }
    // Visual / scene cues without requiring "generate".
    const CUES: &[&str] = &[
        " standing ",
        " sitting ",
        " wearing ",
        " in a ",
        " in the ",
        " at the ",
        " under ",
        " beside ",
        " portrait",
        " landscape",
        " sunset",
        " moonlight",
        " cyberpunk",
        " pixel",
        " sprite",
        " illustration",
        " anime",
        " painted",
        " detailed",
        " lighting",
        " background",
        " forest",
        " city",
        " room",
        " armor",
        " dress",
        " hair",
        " eyes",
        " looking",
        " holding",
        " game asset",
        " game sprite",
        " character sheet",
    ];
    let padded = format!(" {lower} ");
    CUES.iter().any(|c| padded.contains(c)) || words >= 16
}

fn is_short_subject(message: &str) -> bool {
    let t = message.trim();
    if t.is_empty() || ready_syntax(t) || looks_like_scene_brief(t) {
        return false;
    }
    let words = t.split_whitespace().count();
    words <= 6 && matches!(router::direct_media_ask(t), DirectMedia::None)
}

/// True when an Interview turn after a finished image should replace the draft
/// (new short subject or incomplete “help me make …” ask) — not guidance or acks.
fn looks_like_fresh_subject(message: &str) -> bool {
    let msg = message.trim();
    if msg.is_empty() || is_ready_confirm(msg) || looks_like_delta(msg) {
        return false;
    }
    if router::message_is_chat_not_media(msg) {
        return false;
    }
    let lower = msg.to_ascii_lowercase();
    if lower.starts_with("help me ")
        || lower.starts_with("help us ")
        || lower.starts_with("i want help")
        || lower.starts_with("can you help")
    {
        return true;
    }
    is_short_subject(msg)
}

fn media_ask_is_render(ask: DirectMedia) -> bool {
    !matches!(ask, DirectMedia::None)
}

/// Ack / confirm words that should only fire when draft.status is explicitly `ready`.
pub fn is_ready_confirm(message: &str) -> bool {
    matches!(
        message.trim().to_ascii_lowercase().as_str(),
        "go" | "yes" | "y" | "ok" | "okay" | "do it" | "generate" | "run it" | "confirm"
    )
}

pub fn looks_like_delta(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    // Pin / install / unpin are tool turns, not scene deltas — even when they
    // say "add the LoRA". Keep them out of iterate prompt-append paths.
    if looks_like_asset_tool_intent(message) {
        return false;
    }
    if genmeta::wants_reuse(&m) || genmeta::settings_command_only(message) {
        return true;
    }
    const DELTAS: &[&str] = &[
        "make it ",
        "make them ",
        "change the ",
        "change it ",
        "more like ",
        "less like ",
        "same but ",
        "same, but",
        "but with ",
        "add a ",
        "add the ",
        "add more ",
        "remove the ",
        "swap the ",
        "try a ",
        "try the ",
        "darker",
        "brighter",
        "at night",
        "at dusk",
        "closer",
        "wider shot",
        "variations",
        "variation",
        "another angle",
        "tweak",
        "refine",
        "iterate",
        "cfg ",
        "steps ",
        "seed ",
    ];
    DELTAS.iter().any(|d| m.contains(d))
}

/// True when the message is about pinning / unpinning / installing a LoRA (or
/// similar adapter) rather than describing the scene. These must not merge into
/// `draft.prompt` — they are tool turns (`pin_lora` / `install_asset`).
pub fn looks_like_asset_tool_intent(message: &str) -> bool {
    let m = message.trim().to_ascii_lowercase();
    if m.is_empty() {
        return false;
    }
    // Explicit pin / unpin phrasing (session LoRA pins).
    if m.contains("unpin") {
        return true;
    }
    if m.contains("pin the")
        || m.contains("pin this")
        || m.contains("pin that")
        || m.contains("pin it")
        || m.contains("pin my")
        || m.contains("pin an ")
        || m.contains("pin a ")
        || m.contains("pin installed")
        || m.contains("pin the installed")
        || m.starts_with("pin ")
        || m.contains(" please pin")
        || m.contains(" and pin ")
        || m.contains("then pin")
        || m.contains("session pin")
        || m.contains("pinned lora")
        || m.contains("pin lora")
        || m.contains("pin the lora")
        || m.contains("pin this lora")
        || m.contains("pin that lora")
    {
        // Avoid "pin" as in bowling / lapel pin scene briefs without adapter cues.
        if m.contains("lora")
            || m.contains("locon")
            || m.contains("lycoris")
            || m.contains("embedding")
            || m.contains("adapter")
            || m.contains("safetensors")
            || m.contains("civitai")
            || m.contains("model id")
            || m.contains("model ")
            || m.contains("weight")
            || m.contains("session")
            || m.contains("installed")
            || m.contains("for this")
            || m.contains("for the session")
        {
            return true;
        }
        if m.starts_with("pin ") && m.split_whitespace().count() <= 12 {
            return true;
        }
    }
    // Install / download adapter (not a scene).
    let installish = m.contains("install ")
        || m.contains("download ")
        || m.contains("install the")
        || m.contains("download the")
        || m.contains("install it")
        || m.contains("download it");
    if installish
        && (m.contains("lora")
            || m.contains("locon")
            || m.contains("lycoris")
            || m.contains("embedding")
            || m.contains("safetensors")
            || m.contains("civitai")
            || m.contains("adapter")
            || m.contains("model"))
    {
        return true;
    }
    false
}

/// Classify readiness for this turn.
pub fn classify(message: &str, draft: &GenerateDraft) -> Flow {
    let msg = message.trim();
    if msg.is_empty() {
        return if draft.has_prior_generate() {
            Flow::Iterate
        } else {
            Flow::Interview
        };
    }
    if wants_generate_anyway(msg) {
        return Flow::Generate;
    }
    // Bare ack only generates when the draft is explicitly ready (interview finished).
    // Post-generate `idle` + lastArtifact must not re-render on "ok" / "yes".
    if is_ready_confirm(msg) {
        return if draft.is_ready_status() {
            Flow::Generate
        } else if draft.has_last_artifact() {
            Flow::Iterate
        } else {
            Flow::Interview
        };
    }
    if router::message_is_chat_not_media(msg) || looks_like_asset_tool_intent(msg) {
        return Flow::Interview;
    }
    if (draft.has_prior_generate() || draft.has_scene()) && looks_like_delta(msg) {
        return Flow::Iterate;
    }
    // Incomplete “help me make …” / subject-only stays in interview even when
    // visual nouns like "pixel" appear.
    let lower = msg.to_ascii_lowercase();
    if lower.starts_with("help me ")
        || lower.starts_with("help us ")
        || lower.contains("what should i")
        || lower.contains("what should we")
    {
        return Flow::Interview;
    }
    if ready_syntax(msg) || looks_like_scene_brief(msg) {
        return Flow::Generate;
    }
    // New short subject after a finished image starts a fresh interview.
    if is_short_subject(msg) {
        return Flow::Interview;
    }
    if draft.status == "interviewing" {
        return Flow::Interview;
    }
    // Ambiguous mid-length: prefer interview so we build a draft rather than surprise-generate.
    if draft.has_prior_generate() && looks_like_delta(msg) {
        Flow::Iterate
    } else {
        Flow::Interview
    }
}

pub fn merge_patch(base: &GenerateDraft, patch: &Value) -> GenerateDraft {
    let mut out = base.clone();
    if !patch.is_object() {
        return out;
    }
    if let Some(s) = patch.get("status").and_then(|v| v.as_str()) {
        if !s.trim().is_empty() {
            out.status = s.trim().to_string();
        }
    }
    if let Some(s) = patch.get("modality").and_then(|v| v.as_str()) {
        if !s.trim().is_empty() {
            out.modality = s.trim().to_string();
        }
    }
    if let Some(s) = patch.get("prompt").and_then(|v| v.as_str()) {
        let t = s.trim();
        // Models sometimes paste pin/install instructions into draftPatch.prompt —
        // never treat those as a scene, even on an empty draft.
        if !t.is_empty() && !looks_like_asset_tool_intent(t) {
            out.prompt = t.to_string();
        }
    }
    if let Some(s) = patch.get("enhance").and_then(|v| v.as_str()) {
        let t = s.trim();
        out.enhance = if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        };
    }
    if let Some(s) = patch.get("backend").and_then(|v| v.as_str()) {
        if !s.trim().is_empty() {
            out.backend = s.trim().to_string();
        }
    }
    if let Some(s) = patch.get("baseModel").and_then(|v| v.as_str()) {
        let t = s.trim();
        out.base_model = if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        };
    }
    if let Some(s) = patch.get("styleRef").and_then(|v| v.as_str()) {
        let t = s.trim();
        out.style_ref = if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        };
    }
    if let Some(s) = patch.get("lastArtifactId").and_then(|v| v.as_str()) {
        let t = s.trim();
        out.last_artifact_id = if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        };
    }
    if let Some(meta) = patch.get("meta").and_then(|v| v.as_object()) {
        if let Some(s) = meta.get("sampler").and_then(|v| v.as_str()) {
            out.meta.sampler = Some(s.to_string());
        }
        if let Some(n) = meta.get("cfg").and_then(|v| v.as_f64()) {
            out.meta.cfg = Some(n);
        }
        if let Some(n) = meta.get("steps").and_then(|v| v.as_u64()) {
            out.meta.steps = Some(n as u32);
        }
        if let Some(n) = meta.get("clipSkip").and_then(|v| v.as_u64()) {
            out.meta.clip_skip = Some(n as u32);
        }
        if let Some(s) = meta.get("negativePrompt").and_then(|v| v.as_str()) {
            out.meta.negative_prompt = Some(s.to_string());
        }
        if let Some(n) = meta.get("seed").and_then(|v| v.as_i64()) {
            out.meta.seed = Some(n);
        }
        if let Some(s) = meta.get("size").and_then(|v| v.as_str()) {
            out.meta.size = Some(s.to_string());
        }
        if let Some(n) = meta.get("quantity").and_then(|v| v.as_u64()) {
            out.meta.quantity = Some(n as u32);
        }
    }
    if let Some(arr) = patch.get("loras").and_then(|v| v.as_array()) {
        let mut loras = Vec::new();
        for item in arr {
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if name.is_empty() {
                continue;
            }
            loras.push(DraftLora {
                name,
                path: item
                    .get("path")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                scale: item.get("scale").and_then(|v| v.as_f64()).unwrap_or(1.0),
            });
        }
        if !loras.is_empty() {
            out.loras = loras;
        }
    }
    if let Some(iv) = patch.get("interview") {
        if let Ok(parsed) = serde_json::from_value::<DraftInterview>(iv.clone()) {
            if !parsed.answered.is_empty() {
                for a in parsed.answered {
                    if !out.interview.answered.iter().any(|x| x == &a) {
                        out.interview.answered.push(a);
                    }
                }
            }
            // pending replaces when provided (including empty = ready)
            if iv.get("pending").is_some() {
                out.interview.pending = parsed.pending;
            }
            if parsed.notes.is_some() {
                out.interview.notes = parsed.notes;
            }
        }
    }
    out
}

/// Apply message heuristics into the draft (prompt / enhance / meta / modality).
/// Idempotent for deltas: will not append the same message twice.
pub fn apply_message(draft: &GenerateDraft, message: &str, flow: Flow) -> GenerateDraft {
    let mut out = draft.clone();
    let msg = message.trim();
    if msg.is_empty() {
        return out;
    }
    let lower = msg.to_ascii_lowercase();
    let ask = router::direct_media_ask(msg);

    // Only change modality on an explicit media ask. Preserve gif/video/series
    // across interview answers and generate-anyway unless the user asks for a still.
    match ask {
        DirectMedia::Gif => out.modality = "gif".into(),
        DirectMedia::Video => out.modality = "video".into(),
        DirectMedia::Series => out.modality = "series".into(),
        DirectMedia::Picture => out.modality = "picture".into(),
        DirectMedia::None => {}
    }

    if router::looks_like_tag_prompt(&lower) || lower.starts_with("prompt:") {
        out.enhance = Some("off".into());
    }

    let patch = genmeta::patch_from_message(msg);
    apply_gen_patch(&mut out.meta, &patch);

    match flow {
        Flow::Interview => {
            // After a finished image, only a genuine new subject / “help me make …”
            // ask replaces the assembled scene. Guidance, pin/install tool turns,
            // and bare acks leave it alone.
            let after_finished_image = draft.has_last_artifact()
                && draft.status != "interviewing"
                && draft.status != "ready";
            let tool_or_guidance =
                router::message_is_chat_not_media(msg) || looks_like_asset_tool_intent(msg);
            if after_finished_image && (is_ready_confirm(msg) || tool_or_guidance) {
                return out;
            }
            // Pin / install while interviewing: keep the scene; do not append tool text.
            if looks_like_asset_tool_intent(msg) && out.has_scene() {
                out.status = "interviewing".into();
                return out;
            }
            let fresh_after_image = after_finished_image && looks_like_fresh_subject(msg);
            if fresh_after_image || out.prompt.trim().is_empty() {
                // Empty draft + pin intent: leave prompt empty (tool turn, not a subject).
                if looks_like_asset_tool_intent(msg) && !fresh_after_image {
                    out.status = "interviewing".into();
                    return out;
                }
                out.prompt = msg.to_string();
                out.interview.pending = default_pending_topics(msg);
                out.interview.answered.clear();
                out.status = "interviewing".into();
            } else if !out.prompt.eq_ignore_ascii_case(msg)
                && !looks_like_delta(msg)
                && !prompt_already_contains(&out.prompt, msg)
                && msg.split_whitespace().count() >= 2
                && msg.split_whitespace().count() <= 24
                && !tool_or_guidance
                && !is_ready_confirm(msg)
            {
                out.prompt = format!("{}, {}", out.prompt.trim_end_matches('.'), msg);
                if out.interview.pending.is_empty() && !out.has_scene() {
                    out.interview.pending = default_pending_topics(msg);
                }
                if out.has_scene() && out.interview.pending.is_empty() {
                    out.status = "ready".into();
                } else {
                    out.status = "interviewing".into();
                }
            } else {
                if out.interview.pending.is_empty() && !out.has_scene() {
                    out.interview.pending = default_pending_topics(msg);
                }
                if out.has_scene() && out.interview.pending.is_empty() {
                    out.status = "ready".into();
                } else {
                    out.status = "interviewing".into();
                }
            }
        }
        Flow::Generate => {
            if looks_like_asset_tool_intent(msg) {
                // Confirm of pin/install must not append tool prose into the scene.
            } else if !genmeta::reuse_command_only(msg)
                && !wants_generate_anyway(msg)
                && !is_ready_confirm(msg)
            {
                let incoming = strip_prompt_label(msg);
                let interviewing = draft.status == "interviewing" || draft.status == "ready";
                if out.prompt.trim().is_empty() {
                    out.prompt = incoming;
                } else if interviewing {
                    // Preserve interview / draftPatch assembly; merge short answers.
                    if !prompt_already_contains(&out.prompt, &incoming)
                        && incoming.split_whitespace().count() <= 24
                        && !out.prompt.eq_ignore_ascii_case(&incoming)
                    {
                        out.prompt = format!("{}, {}", out.prompt.trim_end_matches('.'), incoming);
                    }
                    // else keep assembled prompt (draftPatch or prior interview)
                } else if looks_like_scene_brief(msg)
                    || ready_syntax(msg)
                    || media_ask_is_render(ask)
                {
                    // Fresh full scene / render ask replaces prior finished draft.
                    out.prompt = incoming;
                } else if !prompt_already_contains(&out.prompt, &incoming)
                    && incoming.split_whitespace().count() <= 24
                {
                    out.prompt = format!("{}, {}", out.prompt.trim_end_matches('.'), incoming);
                }
            }
            // Default still only when modality unset; never clobber gif/video/series
            // unless the user explicitly asked for a still (handled above).
            if out.modality.trim().is_empty() {
                out.modality = "picture".into();
            }
            out.status = "ready".into();
            out.interview.pending.clear();
        }
        Flow::Iterate => {
            // Bare ack after an image: leave draft untouched (do not mark ready).
            if is_ready_confirm(msg) && !wants_generate_anyway(msg) {
                return out;
            }
            if looks_like_asset_tool_intent(msg) {
                return out;
            }
            if looks_like_delta(msg)
                && !genmeta::settings_command_only(msg)
                && !genmeta::reuse_command_only(msg)
            {
                if out.prompt.trim().is_empty() {
                    out.prompt = msg.to_string();
                } else if !genmeta::wants_reuse(msg) && !prompt_already_contains(&out.prompt, msg) {
                    let base = out.prompt.trim_end_matches('.').to_string();
                    out.prompt = format!("{base}; {msg}");
                }
            } else if looks_like_scene_brief(msg) || ready_syntax(msg) {
                out.prompt = strip_prompt_label(msg);
            }
            out.status = "ready".into();
        }
    }
    out
}

/// Gate used by `/v1/chat`: bare ack after a finished image must not re-render.
/// Evaluated against the **incoming** session draft (before `apply_message`).
pub fn bare_ack_suppresses_generate(incoming: &GenerateDraft, message: &str) -> bool {
    is_ready_confirm(message)
        && incoming.has_last_artifact()
        && !incoming.is_ready_status()
        && !wants_generate_anyway(message)
}

fn prompt_already_contains(prompt: &str, fragment: &str) -> bool {
    let p = prompt.to_ascii_lowercase();
    let f = fragment.trim().to_ascii_lowercase();
    if f.is_empty() {
        return true;
    }
    p.contains(&f) || p.ends_with(&format!("; {f}")) || p.ends_with(&format!(", {f}"))
}

fn default_pending_topics(message: &str) -> Vec<String> {
    let lower = message.to_ascii_lowercase();
    let mut pending = Vec::new();
    // Subject-ish short asks still need setting + mood.
    if is_short_subject(message) || lower.contains("help me") || lower.contains("what should") {
        pending.push("subject".into());
        pending.push("setting".into());
        pending.push("mood".into());
    } else {
        pending.push("setting".into());
        pending.push("mood".into());
    }
    pending
}

fn strip_prompt_label(message: &str) -> String {
    let mut t = message.trim().to_string();
    let lower = t.to_ascii_lowercase();
    for prefix in ["prompt:", "positive prompt:", "sd prompt:"] {
        if lower.starts_with(prefix) {
            t = t[prefix.len()..].trim().to_string();
            break;
        }
    }
    t
}

fn apply_gen_patch(meta: &mut DraftMeta, patch: &GenPatch) {
    if let Some(s) = &patch.sampler {
        meta.sampler = Some(s.clone());
    }
    if let Some(n) = patch.cfg {
        meta.cfg = Some(n);
    }
    if let Some(n) = patch.steps {
        meta.steps = Some(n);
    }
    if let Some(n) = patch.clip_skip {
        meta.clip_skip = Some(n);
    }
    if let Some(n) = patch.seed {
        meta.seed = Some(n);
    }
    if let Some(n) = patch.quantity {
        meta.quantity = Some(n);
    }
    if let Some(s) = &patch.size {
        meta.size = Some(s.clone());
    }
    if let Some(s) = &patch.negative_prompt {
        meta.negative_prompt = Some(s.clone());
    }
}

/// Snapshot draft after a successful generate.
pub fn mark_generated(
    draft: &GenerateDraft,
    prompt: &str,
    artifact_id: Option<&str>,
) -> GenerateDraft {
    let mut out = draft.clone();
    if !prompt.trim().is_empty() {
        out.prompt = prompt.trim().to_string();
    }
    if let Some(id) = artifact_id.map(str::trim).filter(|s| !s.is_empty()) {
        out.last_artifact_id = Some(id.to_string());
    }
    out.status = "idle".into();
    out.interview.pending.clear();
    out
}

/// Build generate_image / generate_video / run_session args from draft + message.
pub fn draft_to_generate_args(draft: &GenerateDraft, message: &str) -> (String, Value) {
    let prompt = if draft.prompt.trim().is_empty() {
        message.trim().to_string()
    } else {
        draft.prompt.trim().to_string()
    };
    let modality = draft.modality.as_str();
    let mut args = json!({
        "prompt": prompt,
        "batch": false,
    });
    if let Some(obj) = args.as_object_mut() {
        if let Some(e) = draft.enhance.as_deref().filter(|s| !s.is_empty()) {
            obj.insert("enhance".into(), json!(e));
        }
        if let Some(s) = draft.style_ref.as_deref().filter(|s| !s.is_empty()) {
            obj.insert("styleRef".into(), json!(s));
        }
        if let Some(s) = draft.meta.sampler.as_deref() {
            obj.insert("sampler".into(), json!(s));
        }
        if let Some(n) = draft.meta.cfg {
            obj.insert("cfg".into(), json!(n));
        }
        if let Some(n) = draft.meta.steps {
            obj.insert("steps".into(), json!(n));
        }
        if let Some(n) = draft.meta.clip_skip {
            obj.insert("clipSkip".into(), json!(n));
        }
        if let Some(s) = draft.meta.negative_prompt.as_deref() {
            obj.insert("negativePrompt".into(), json!(s));
        }
        if let Some(n) = draft.meta.seed {
            obj.insert("seed".into(), json!(n));
        }
        if let Some(s) = draft.meta.size.as_deref() {
            obj.insert("size".into(), json!(s));
        }
        if let Some(n) = draft.meta.quantity {
            obj.insert("quantity".into(), json!(n));
        }
        if genmeta::wants_reuse(message) {
            obj.insert("reuse".into(), json!(true));
        }
        if draft.meta.sampler.is_some()
            || draft.meta.cfg.is_some()
            || draft.meta.steps.is_some()
            || draft.meta.clip_skip.is_some()
            || draft.meta.seed.is_some()
            || draft.meta.quantity.is_some()
        {
            obj.insert("persistMeta".into(), json!(true));
        }
    }

    if modality == "gif" || modality == "video" {
        if let Some(obj) = args.as_object_mut() {
            obj.insert("modality".into(), json!(modality));
        }
        ("generate_video".into(), args)
    } else if modality == "series"
        || message.to_ascii_lowercase().contains("variations")
        || message.to_ascii_lowercase().contains("run session")
    {
        let mut series = json!({ "goal": prompt });
        if let (Some(src), Some(dst)) = (args.as_object(), series.as_object_mut()) {
            for (k, v) in src {
                if k != "prompt" && k != "batch" {
                    dst.insert(k.clone(), v.clone());
                }
            }
        }
        ("run_session".into(), series)
    } else {
        ("generate_image".into(), args)
    }
}

pub fn enhance_for_ready_message(message: &str) -> Option<&'static str> {
    let lower = message.trim().to_ascii_lowercase();
    if router::looks_like_tag_prompt(&lower) || lower.starts_with("prompt:") {
        Some("off")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_subject_interviews() {
        let d = GenerateDraft::default();
        assert_eq!(classify("pixel hero", &d), Flow::Interview);
        assert_eq!(classify("Frankie Foster", &d), Flow::Interview);
        assert_eq!(
            classify("help me make a pixel game asset slime character", &d),
            Flow::Interview
        );
    }

    #[test]
    fn interview_answer_merges_into_prompt() {
        let d = GenerateDraft {
            status: "interviewing".into(),
            prompt: "pixel slime".into(),
            ..Default::default()
        };
        let next = apply_message(
            &d,
            "forest clearing, cute front-view game sprite, bright colors",
            Flow::Generate,
        );
        assert!(next.prompt.to_ascii_lowercase().contains("pixel slime"));
        assert!(next.prompt.to_ascii_lowercase().contains("forest clearing"));
    }

    #[test]
    fn clear_render_generates() {
        let d = GenerateDraft::default();
        assert_eq!(
            classify("draw me a winged warrior by a canyon waterfall", &d),
            Flow::Generate
        );
    }

    #[test]
    fn scene_brief_generates() {
        let d = GenerateDraft::default();
        let scene = "a small pixel-art slime monster standing in a mossy forest clearing, game asset style, front view, bright lighting";
        assert!(looks_like_scene_brief(scene));
        assert_eq!(classify(scene, &d), Flow::Generate);
    }

    #[test]
    fn guidance_stays_interview() {
        let d = GenerateDraft::default();
        assert_eq!(
            classify("what LoRA would fit a Nordic look?", &d),
            Flow::Interview
        );
        assert_eq!(
            classify("help me decide on a pixel game asset", &d),
            Flow::Interview
        );
    }

    #[test]
    fn pin_lora_intent_does_not_pollute_prompt() {
        let d = GenerateDraft {
            status: "interviewing".into(),
            prompt: "cute slime enemy sprite for a 2D RPG".into(),
            ..Default::default()
        };
        let pin = "Pin the installed Illustrious LoRA \"pixel_character_sprite_illustrious.safetensors\" (CivitAI model 1936887) for this session at weight 0.7. Trigger words if useful: pixel_character_sprite, pixel art.";
        assert!(looks_like_asset_tool_intent(pin));
        assert_eq!(classify(pin, &d), Flow::Interview);
        let next = apply_message(&d, pin, Flow::Interview);
        assert_eq!(next.prompt, d.prompt);
        assert!(!next
            .prompt
            .to_ascii_lowercase()
            .contains("pin the installed"));
        // Confirm path (Generate flow) must not append either.
        let after_confirm = apply_message(&d, pin, Flow::Generate);
        assert_eq!(after_confirm.prompt, d.prompt);
        // Model draftPatch with pin prose must not overwrite a scene.
        let patched = merge_patch(
            &d,
            &serde_json::json!({ "prompt": pin, "status": "interviewing" }),
        );
        assert_eq!(patched.prompt, d.prompt);
        // Empty draft: pin prose must not become the scene either.
        let empty = GenerateDraft::default();
        let patched_empty = merge_patch(
            &empty,
            &serde_json::json!({ "prompt": pin, "status": "interviewing" }),
        );
        assert!(patched_empty.prompt.trim().is_empty());
        let applied_empty = apply_message(&empty, pin, Flow::Interview);
        assert!(applied_empty.prompt.trim().is_empty());
    }

    #[test]
    fn add_the_lora_pin_is_not_iterate_delta() {
        let d = GenerateDraft {
            prompt: "a pixel slime".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        let msg = "add the LoRA pixel_character_sprite and pin it for this session";
        assert!(looks_like_asset_tool_intent(msg));
        assert!(!looks_like_delta(msg));
        assert_eq!(classify(msg, &d), Flow::Interview);
    }

    #[test]
    fn generate_anyway_overrides() {
        let d = GenerateDraft::default();
        assert_eq!(classify("just generate", &d), Flow::Generate);
        assert_eq!(classify("generate anyway", &d), Flow::Generate);
    }

    #[test]
    fn iterate_when_prior_and_delta() {
        let d = GenerateDraft {
            prompt: "a pixel slime in a forest".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        assert_eq!(classify("make it night", &d), Flow::Iterate);
        assert_eq!(classify("same settings", &d), Flow::Iterate);
    }

    #[test]
    fn ok_after_generate_does_not_retrigger() {
        let d = GenerateDraft {
            prompt: "a pixel slime in a forest".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        assert!(!d.is_ready_status());
        assert_ne!(classify("ok", &d), Flow::Generate);
        assert_ne!(classify("yes", &d), Flow::Generate);
        // Routes path: gate uses incoming draft; apply must not flip idle→ready on ack.
        assert!(bare_ack_suppresses_generate(&d, "ok"));
        assert!(bare_ack_suppresses_generate(&d, "yes"));
        let flow = classify("ok", &d);
        let after = apply_message(&d, "ok", flow);
        assert!(!after.is_ready_status(), "ack must not mark draft ready");
        // Simulate emit-generate condition from chat_run (gate from *incoming* draft).
        let would_emit = matches!(flow, Flow::Iterate | Flow::Generate)
            && !bare_ack_suppresses_generate(&d, "ok")
            && (after.has_scene() || (after.is_ready_status() && is_ready_confirm("ok")));
        assert!(!would_emit, "chat_run must not emit generate for bare ack");
    }

    #[test]
    fn help_me_after_image_replaces_prompt() {
        let d = GenerateDraft {
            prompt: "a pixel slime in a forest".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        let msg = "help me make a pixel game asset slime character";
        let next = apply_message(&d, msg, Flow::Interview);
        assert_eq!(next.prompt, msg);
        assert_eq!(next.status, "interviewing");
        assert!(!next.prompt.contains("forest"));
    }

    #[test]
    fn guidance_after_image_preserves_prompt() {
        let d = GenerateDraft {
            prompt: "a pixel slime in a forest".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        let next = apply_message(&d, "how should I improve this?", Flow::Interview);
        assert_eq!(next.prompt, "a pixel slime in a forest");
        assert_eq!(next.status, "idle");
    }

    #[test]
    fn interview_ack_after_image_preserves_prompt() {
        let d = GenerateDraft {
            prompt: "a pixel slime in a forest".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        // Even if routed as Interview (e.g. mock), bare ack must not wipe the scene.
        let next = apply_message(&d, "ok", Flow::Interview);
        assert_eq!(next.prompt, "a pixel slime in a forest");
        assert_eq!(next.status, "idle");
    }

    #[test]
    fn motion_modality_preserved_on_generate_anyway() {
        let d = GenerateDraft {
            modality: "gif".into(),
            prompt: "a cat waving".into(),
            status: "ready".into(),
            ..Default::default()
        };
        let next = apply_message(&d, "just generate", Flow::Generate);
        assert_eq!(next.modality, "gif");
    }

    #[test]
    fn still_ask_overrides_gif_modality() {
        let d = GenerateDraft {
            modality: "gif".into(),
            prompt: "a cat waving".into(),
            status: "idle".into(),
            ..Default::default()
        };
        let next = apply_message(
            &d,
            "draw me a winged warrior by a canyon waterfall",
            Flow::Generate,
        );
        assert_eq!(next.modality, "picture");
    }

    #[test]
    fn ready_confirm_generates_when_explicitly_ready() {
        let d = GenerateDraft {
            prompt: "a pixel slime in a forest clearing, bright lighting".into(),
            status: "ready".into(),
            ..Default::default()
        };
        assert!(d.is_ready_status());
        assert_eq!(classify("go", &d), Flow::Generate);
    }

    #[test]
    fn iterate_delta_not_appended_twice() {
        let d = GenerateDraft {
            prompt: "a pixel slime".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        let once = apply_message(&d, "make it night", Flow::Iterate);
        assert_eq!(once.prompt.matches("make it night").count(), 1);
        let twice = apply_message(&once, "make it night", Flow::Iterate);
        assert_eq!(twice.prompt.matches("make it night").count(), 1);
    }

    #[test]
    fn new_subject_after_image_starts_fresh() {
        let d = GenerateDraft {
            prompt: "a pixel slime in a forest".into(),
            last_artifact_id: Some("abc".into()),
            status: "idle".into(),
            ..Default::default()
        };
        let next = apply_message(&d, "Frankie Foster", Flow::Interview);
        assert_eq!(next.prompt, "Frankie Foster");
        assert_eq!(next.status, "interviewing");
        assert!(!next.interview.pending.is_empty());
    }

    #[test]
    fn tag_prompt_is_ready() {
        let tags = "1girl, solo, blue hair, school uniform, looking at viewer, detailed background, masterpiece";
        assert!(ready_syntax(tags));
        assert_eq!(enhance_for_ready_message(tags), Some("off"));
    }

    #[test]
    fn merge_patch_and_mark_generated() {
        let base = GenerateDraft::default();
        let patched = merge_patch(
            &base,
            &json!({
                "prompt": "pixel slime",
                "interview": { "answered": ["subject"], "pending": ["mood"] },
                "status": "interviewing"
            }),
        );
        assert_eq!(patched.prompt, "pixel slime");
        assert_eq!(patched.interview.pending, vec!["mood".to_string()]);
        let done = mark_generated(&patched, "pixel slime at night", Some("art-1"));
        assert_eq!(done.last_artifact_id.as_deref(), Some("art-1"));
        assert!(done.interview.pending.is_empty());
        assert_eq!(done.status, "idle");
    }

    #[test]
    fn draft_to_args_image() {
        let d = GenerateDraft {
            prompt: "pixel hero idle".into(),
            meta: DraftMeta {
                steps: Some(28),
                ..Default::default()
            },
            ..Default::default()
        };
        let (ty, args) = draft_to_generate_args(&d, "go");
        assert_eq!(ty, "generate_image");
        assert_eq!(args["prompt"], "pixel hero idle");
        assert_eq!(args["steps"], 28);
    }
}
