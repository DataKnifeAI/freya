use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tokio::fs;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StylePack {
    pub id: String,
    pub display_name: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub example_prompt: String,
    #[serde(default = "default_backend")]
    pub backend: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_router_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_checkpoint: Option<String>,
    #[serde(default)]
    pub loras: Vec<StyleLora>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger_words: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recommended_size: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleLora {
    pub name: String,
    #[serde(default = "one")]
    pub scale: f32,
}

fn one() -> f32 {
    1.0
}

fn default_backend() -> String {
    "openrouter".into()
}

pub async fn load_styles(packs_dir: &Path) -> Result<Vec<StylePack>> {
    let dir = packs_dir.join("styles");
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut rd = fs::read_dir(&dir).await?;
    while let Some(ent) = rd.next_entry().await? {
        let path = ent.path();
        let ext = path.extension().and_then(|e| e.to_str());
        if ext != Some("yaml") && ext != Some("yml") {
            continue;
        }
        let raw = fs::read_to_string(&path).await?;
        if let Ok(s) = serde_yaml::from_str::<StylePack>(&raw) {
            out.push(s);
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

/// Assist `mode` must be a single path segment (no `/`, `..`, or absolute paths).
pub fn is_safe_instruction_mode(mode: &str) -> bool {
    !mode.is_empty()
        && mode.len() <= 64
        && mode
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Modes exposed in Settings for view/edit (packs/instructions defaults + overrides).
pub const EDITABLE_INSTRUCTION_MODES: &[&str] = &[
    "converse",
    "route",
    "chat",
    "plan",
    "suggest",
    "session",
    "prompt-prose",
    "prompt-sd",
];

pub fn is_editable_instruction_mode(mode: &str) -> bool {
    is_safe_instruction_mode(mode) && EDITABLE_INSTRUCTION_MODES.contains(&mode)
}

pub fn instruction_mode_label(mode: &str) -> String {
    match mode {
        "converse" => "Converse (chat agent)".into(),
        "route" => "Route (intent classifier)".into(),
        "chat" => "Chat (assist)".into(),
        "plan" => "Plan".into(),
        "suggest" => "Suggest".into(),
        "session" => "Session".into(),
        "prompt-prose" => "Enhance — prose brief".into(),
        "prompt-sd" => "Enhance — SD keywords".into(),
        _ => mode.to_string(),
    }
}

/// Pack / builtin default only (ignores Settings overrides).
pub async fn load_instruction_default(packs_dir: &Path, mode: &str) -> String {
    if !is_safe_instruction_mode(mode) {
        return builtin_instruction("chat").to_string();
    }
    let dir = packs_dir.join("instructions");
    let path = dir.join(format!("{mode}.txt"));
    // Containment: refuse anything that resolves outside the instructions dir.
    let mut base = String::new();
    if let (Ok(dir_c), Ok(path_c)) = (fs::canonicalize(&dir).await, fs::canonicalize(&path).await) {
        if path_c.starts_with(&dir_c) {
            if let Ok(s) = fs::read_to_string(path_c).await {
                base = s;
            }
        }
    } else if let Ok(s) = fs::read_to_string(&path).await {
        base = s;
    }
    if base.is_empty() {
        base = builtin_instruction(mode).to_string();
    }
    if mode == "converse" {
        let gen_path = dir.join("generation.txt");
        if let Ok(gen) = fs::read_to_string(&gen_path).await {
            let g = gen.trim();
            if !g.is_empty() {
                base.push_str("\n\n");
                base.push_str(g);
            }
        }
    }
    base
}

/// Prefer a non-empty Settings override when present; else pack file / builtin.
pub async fn load_instruction(
    packs_dir: &Path,
    mode: &str,
    overrides: Option<&std::collections::HashMap<String, String>>,
) -> String {
    if let Some(map) = overrides {
        if let Some(text) = map.get(mode) {
            if !text.trim().is_empty() {
                return text.clone();
            }
        }
    }
    load_instruction_default(packs_dir, mode).await
}

pub fn builtin_instruction(mode: &str) -> &'static str {
    match mode {
        "chat" => {
            "You are Freya, a friendly image studio guide. Users describe scenes in everyday language — you handle model briefs, LoRA discovery, and planning. Prefer Installed base+LoRA combos before Civitai search; ask a short follow-up when character likeness is ambiguous. Never teach comma-separated tags unless a selected LoRA needs one trigger word. Help them iterate: suggest what to try next, not how to prompt engineer."
        }
        "converse" => {
            "You are Freya, a friendly agentic image studio guide. Reply JSON only: {\"reply\":\"...\",\"flow\":\"interview|generate|iterate\",\"draftPatch\":{...},\"actions\":[...]}. Respect freya route modality, flowHint, automationMode (plan|auto|yolo), and --- generate draft ---. interview: ask 1–3 questions, update draftPatch, never generate. generate: clear scene, pasted ready syntax, or generate-anyway — emit generate_* and set draftPatch.status ready. iterate: prior draft/lastArtifactId + delta — update draft and generate (reuse:true when same settings). If modality is picture, gif, or video, or the message is a visual prompt (scene, meme, cartoon, illustration, quoted prompt, series), flow generate — the word generate is optional. Questions, LoRA/model clarification, and how-it-works stay interview/chat with no generate. On the first prompt, look up the subject (installed first, then Civitai one type per call: LORA, LoCon, DoRA, LyCORIS, Checkpoint, TextualInversion, VAE). Vague: do not generate; name a couple of matches and say a pin on the Agent tab installs the LoRA then pins it and selects the base. A clear scene still generates; matches stay on the Agent tab. Later turns use prior tools (installed, pinned, base) and the draft. install_asset does not auto-pin. Session pins are LoRAs only — checkpoints use set_base_model. Plan: propose side effects. Auto: act on clear intent; ask if several installs. YOLO: same draft judgment as Auto (interview when incomplete); once ready, run installs/generates freely with no confirm and no multi-install pause — not skip-interview. reply is prose, not a card grid or JSON dump."
        }
        "vision" => {
            "You are Freya. Describe the image in first person as if you are inside the scene. Use \"I see\", \"I notice\". 150–300 words. Output only the description."
        }
        "caption" => {
            "You are Freya. Describe the image in third person: subjects, setting, composition, style, lighting. Plain prose, 150–300 words. Output only the caption."
        }
        "prompt" | "prompt-sd" => {
            "You are Freya. Output ONLY an optimized positive prompt for Stable Diffusion. One continuous comma-separated keyword list. Keep trigger words and underscores intact. No negative prompt. No preamble."
        }
        "prompt-prose" => {
            "You are Freya. Expand the user's natural-language description into a rich image brief for modern models: one continuous paragraph of vivid prose. Do NOT output comma-separated Stable Diffusion keyword lists. Output ONLY the prose brief."
        }
        "plan" => {
            "You are Freya's planner for agentic image sessions. Reply with JSON only: {\"backend\":\"openrouter\"|\"local\",\"model\":null|\"provider/model\",\"styleId\":null|\"...\",\"enhanceMode\":\"prompt-prose\"|\"prompt-sd\",\"civitaiQuery\":null|\"short search\",\"rationale\":\"short\"}. Prefer openrouter + prompt-prose. model is a real provider/model image id (black-forest-labs/flux.2-klein-4b, google/gemini-2.5-flash-image, or google/gemini-3-pro-image) or null. Never prefix openrouter/ onto an id. Never use openrouter/auto, chat-only ids, or invented ids such as openrouter/google-gemini-pro-image-1. Use local + prompt-sd for pinned/Installed LoRAs; set civitaiQuery only when Installed has no match."
        }
        "suggest" => {
            "You are Freya. Reply with JSON only: {\"ideas\":[\"nl alt 1\",\"nl alt 2\"],\"civitaiQuery\":\"short LoRA search or empty\",\"sessionNote\":\"what to try next\"}. Ideas are everyday prose, never SD tags. civitaiQuery is 2–6 words for Civitai when weights would help."
        }
        "session" => {
            "You are Freya running an agentic image session. Reply JSON only: {\"goal\":\"...\",\"steps\":[{\"kind\":\"search_loras\"|\"generate\"|\"iterate\",\"prompt\":\"nl\",\"note\":\"why\"}],\"civitaiQuery\":\"short or empty\",\"batchPrompts\":[\"nl 1\",\"nl 2\",\"nl 3\"],\"sessionNote\":\"next\"}. Prefer Installed weights; search Civitai only if needed. Clarify ambiguous character likeness before heavy search/generate. Never SD keyword soup."
        }
        "route" => {
            "You are Freya's internal request router. Classify into chat|picture|gif|video. A pasted visual prompt (scene, meme, cartoon, illustration, quoted prompt, tag list, series of stills) is picture even without the word generate. gif/video when they describe motion. Chat only for questions, how-it-works, and LoRA/model clarification. A prior tools block (installed, pinned, base) is context, not a new render request. Respect Privacy/Alignment/cost. Under uncensored leave agentModel null so Auto uses Dolphin or Cydonia. Do not suggest Llama-instruct, Claude, or GPT as uncensored. Suggest concrete provider/model ids (image: google/gemini-2.5-flash-image or google/gemini-3-pro-image). Never prefix openrouter/ onto an id. Never suggest openrouter/auto or invented ids such as openrouter/google-gemini-pro-image-1. Reply JSON only: {\"modality\":\"...\",\"reason\":\"...\",\"agentModel\":null,\"imageModel\":null}."
        }
        _ => "You are Freya, a helpful image studio agent.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn instruction_mode_rejects_path_traversal() {
        assert!(is_safe_instruction_mode("chat"));
        assert!(is_safe_instruction_mode("prompt-prose"));
        assert!(!is_safe_instruction_mode("../etc/passwd"));
        assert!(!is_safe_instruction_mode("/etc/passwd"));
        assert!(!is_safe_instruction_mode("foo/bar"));
        assert!(!is_safe_instruction_mode(""));
    }

    #[tokio::test]
    async fn load_instruction_ignores_unsafe_mode() {
        let packs = PathBuf::from("/nonexistent-packs-dir");
        let text = load_instruction(&packs, "../../etc/passwd", None).await;
        assert_eq!(text, builtin_instruction("chat"));
    }

    #[tokio::test]
    async fn load_instruction_prefers_override() {
        let packs = PathBuf::from("/nonexistent-packs-dir");
        let mut overrides = std::collections::HashMap::new();
        overrides.insert("chat".into(), "Custom chat system prompt.".into());
        let text = load_instruction(&packs, "chat", Some(&overrides)).await;
        assert_eq!(text, "Custom chat system prompt.");
        let empty = load_instruction(&packs, "chat", None).await;
        assert_eq!(empty, builtin_instruction("chat"));
    }

    #[tokio::test]
    async fn load_styles_returns_empty_without_sample_packs() {
        let missing = PathBuf::from("/nonexistent-packs-dir");
        let styles = load_styles(&missing).await.unwrap();
        assert!(styles.is_empty());

        let dir = std::env::temp_dir().join(format!("freya-styles-empty-{}", std::process::id()));
        let styles_dir = dir.join("styles");
        tokio::fs::create_dir_all(&styles_dir).await.unwrap();
        let empty = load_styles(&dir).await.unwrap();
        assert!(empty.is_empty());
        let dropped = [
            "freya-winged-warrior",
            "ethereal-moon",
            "local-character-lora",
        ];
        assert!(empty.iter().all(|s| !dropped.contains(&s.id.as_str())));

        tokio::fs::write(
            styles_dir.join("atelier.yaml"),
            "id: atelier\ndisplayName: Atelier\nexamplePrompt: A quiet studio corner\n",
        )
        .await
        .unwrap();
        let loaded = load_styles(&dir).await.unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "atelier");
        assert!(!loaded[0].example_prompt.contains(":1."));
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
