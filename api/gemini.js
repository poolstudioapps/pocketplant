// Proxy Vercel Plant Pocket
// - Route par défaut : Gemini (Google GenerativeLanguage API).
// - Fallback OpenAI Chat : si le modèle commence par "gpt-", "o3", "o4" ou
//   "chatgpt-", on route vers OpenAI /v1/chat/completions et on réencapsule la
//   réponse au format Gemini { candidates: [{ content: { parts: [{ text }] } }] }
//   pour que l'app consomme la réponse sans rien changer côté client.
// - Fallback OpenAI Image : si le modèle commence par "gpt-image-" ou "dall-e-",
//   on route vers /v1/images/generations et on réencapsule la réponse au format
//   Gemini { candidates: [{ content: { parts: [{ inlineData: { mimeType, data } }] } }] }
//   (camelCase pour matcher le parsing côté app).
//
// Discovery dynamique :
//   { action: 'list-gemini-models' }       → liste Gemini triée par coût
//   { action: 'list-openai-models' }       → liste OpenAI chat triée par coût
//   { action: 'list-openai-image-models' } → liste OpenAI image triée par coût

function detectProvider(model) {
  const m = String(model || "").toLowerCase();
  if (m.startsWith("gpt-image-") || m.startsWith("dall-e-")) {
    return "openai-image";
  }
  if (
    m.startsWith("gpt-") ||
    m.startsWith("o3") ||
    m.startsWith("o4") ||
    m.startsWith("chatgpt-")
  ) {
    return "openai-chat";
  }
  return "gemini";
}

// ─────────────────────────────────────────────────────────────────────
// Traduction Gemini ↔ OpenAI Chat Completions
// ─────────────────────────────────────────────────────────────────────

// Traduit un payload Gemini vers un body OpenAI Chat Completions.
// Gemini : { contents: [{ parts: [{ text } | { inline_data: { mime_type, data } }] }], generationConfig: { temperature, responseMimeType } }
// OpenAI  : { model, messages: [{ role: 'user', content: <string | array parts> }], temperature, response_format? }
function geminiPayloadToOpenAI(model, payload) {
  const parts = payload?.contents?.[0]?.parts ?? [];
  const temperature = payload?.generationConfig?.temperature ?? 0.3;
  const wantsJson =
    payload?.generationConfig?.responseMimeType === "application/json";

  const hasImage = parts.some((p) => p?.inline_data);

  let content;
  if (hasImage) {
    content = parts.map((p) => {
      if (p?.inline_data) {
        const mime = p.inline_data.mime_type || "image/jpeg";
        return {
          type: "image_url",
          image_url: { url: `data:${mime};base64,${p.inline_data.data}` },
        };
      }
      return { type: "text", text: p?.text ?? "" };
    });
  } else {
    content = parts
      .map((p) => p?.text ?? "")
      .filter(Boolean)
      .join("\n\n");
  }

  const body = {
    model,
    messages: [{ role: "user", content }],
  };

  // GPT-5 family et reasoning models (o3/o4) n'acceptent que la temperature
  // par défaut (1). On omet le champ pour laisser la valeur par défaut.
  const lowered = String(model).toLowerCase();
  const isRestrictedTemp =
    lowered.startsWith("gpt-5") ||
    lowered.startsWith("o3") ||
    lowered.startsWith("o4");
  if (!isRestrictedTemp) {
    body.temperature = temperature;
  }

  if (wantsJson) {
    body.response_format = { type: "json_object" };
  }

  return body;
}

// Réencapsule une réponse OpenAI Chat en format Gemini pour compat app.
function openAIResponseToGemini(openAIData) {
  const text = openAIData?.choices?.[0]?.message?.content ?? "";
  return {
    candidates: [{ content: { parts: [{ text }] } }],
  };
}

// ─────────────────────────────────────────────────────────────────────
// Traduction Gemini ↔ OpenAI Image Generations
// ─────────────────────────────────────────────────────────────────────

// Traduit un payload Gemini (contents.parts[*].text) vers un body
// OpenAI /v1/images/generations. On concatène tous les textes comme prompt
// et on ignore les parts image (OpenAI ne fait pas d'img-to-img ici).
function geminiPayloadToOpenAIImage(model, payload) {
  const contents = Array.isArray(payload?.contents) ? payload.contents : [];
  const prompt = contents
    .flatMap((c) => (Array.isArray(c?.parts) ? c.parts : []))
    .map((p) => p?.text ?? "")
    .filter(Boolean)
    .join("\n\n");

  return {
    model,
    prompt,
    size: "1024x1024",
    n: 1,
    response_format: "b64_json",
  };
}

// Réencapsule une réponse OpenAI Image en format Gemini camelCase
// (inlineData / mimeType) pour matcher le parsing côté app
// (src/services/geminiImage.ts lit part.inlineData.data / mimeType).
function openAIImageResponseToGemini(openAIData) {
  const b64 = openAIData?.data?.[0]?.b64_json ?? "";
  return {
    candidates: [
      {
        content: {
          parts: [
            {
              inlineData: {
                mimeType: "image/png",
                data: b64,
              },
            },
          ],
        },
      },
    ],
  };
}

// ─────────────────────────────────────────────────────────────────────
// Discovery OpenAI chat — liste les modèles dispos, triés du moins cher
// au plus cher. Appelé via { action: 'list-openai-models' }.
// ─────────────────────────────────────────────────────────────────────

function getOpenAIPriority(name) {
  const n = name.toLowerCase();

  let tier;
  if (n.includes("nano")) tier = 100;
  else if (n.includes("mini")) tier = 200;
  else if (n.includes("pro")) tier = 600;
  else tier = 400;

  // Extraction du numéro de version majeur (gpt-4o → 4, gpt-5 → 5, o3 → 3)
  const gptMatch = n.match(/gpt-(\d+(?:\.\d+)?)/);
  const oMatch = n.match(/^o(\d+)/);
  const version = gptMatch
    ? parseFloat(gptMatch[1])
    : oMatch
      ? parseFloat(oMatch[1])
      : 0;

  return tier + version;
}

function isChatModel(id) {
  const n = id.toLowerCase();

  // On garde : gpt-*, o3-*, o4-*, chatgpt-*
  const isCandidate =
    n.startsWith("gpt-") ||
    n.startsWith("o3") ||
    n.startsWith("o4") ||
    n.startsWith("chatgpt-");
  if (!isCandidate) return false;

  // On exclut les modèles non-chat / spécialisés
  const excluded = [
    "realtime",
    "audio",
    "image",
    "tts",
    "whisper",
    "embedding",
    "instruct",
    "search",
    "moderation",
    "transcribe",
    "dall-e",
  ];
  if (excluded.some((kw) => n.includes(kw))) return false;

  // On exclut les alias datés (gpt-4o-2024-08-06, gpt-4o-mini-2024-07-18, ...)
  // On garde l'alias sans date (gpt-4o, gpt-4o-mini) qui pointe toujours sur la latest.
  if (/-\d{4}(-\d{2}-\d{2})?$/.test(n)) return false;
  if (/-\d{4}$/.test(n)) return false;

  // On exclut les preview/snapshot trop spécifiques (chatgpt-4o-latest OK, gpt-4-0613 non)
  if (/-\d{3,4}$/.test(n)) return false;

  return true;
}

async function listOpenAIModels(openAIKey) {
  const r = await fetch("https://api.openai.com/v1/models", {
    headers: { Authorization: `Bearer ${openAIKey}` },
  });

  if (!r.ok) {
    throw new Error(`OpenAI /v1/models returned ${r.status}`);
  }

  const data = await r.json();
  const all = Array.isArray(data?.data) ? data.data : [];

  return all
    .map((m) => m.id)
    .filter((id) => typeof id === "string" && isChatModel(id))
    .sort((a, b) => getOpenAIPriority(a) - getOpenAIPriority(b));
}

// ─────────────────────────────────────────────────────────────────────
// Discovery OpenAI Image — liste les modèles image dispos, triés du moins
// cher au plus cher (gpt-image-1 < dall-e-2 < dall-e-3). Fallback statique
// si la discovery ne remonte rien (OpenAI ne flag pas toujours proprement).
// ─────────────────────────────────────────────────────────────────────

function getOpenAIImagePriority(name) {
  const n = name.toLowerCase();
  if (n.startsWith("gpt-image-")) return 100;
  if (n === "dall-e-2") return 200;
  if (n === "dall-e-3") return 300;
  if (n.startsWith("dall-e-")) return 250;
  return 900;
}

function isImageModel(id) {
  const n = id.toLowerCase();
  if (n.startsWith("gpt-image-")) return true;
  if (n.startsWith("dall-e-")) return true;
  return false;
}

async function listOpenAIImageModels(openAIKey) {
  const STATIC_FALLBACK = ["gpt-image-1", "dall-e-3"];

  try {
    const r = await fetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${openAIKey}` },
    });

    if (!r.ok) {
      return STATIC_FALLBACK;
    }

    const data = await r.json();
    const all = Array.isArray(data?.data) ? data.data : [];

    const discovered = all
      .map((m) => m.id)
      .filter((id) => typeof id === "string" && isImageModel(id))
      .sort((a, b) => getOpenAIImagePriority(a) - getOpenAIImagePriority(b));

    return discovered.length > 0 ? discovered : STATIC_FALLBACK;
  } catch {
    return STATIC_FALLBACK;
  }
}

// ─────────────────────────────────────────────────────────────────────
// Discovery Gemini — liste les modèles supportant generateContent,
// triés flash (moins cher) → classic → pro.
// ─────────────────────────────────────────────────────────────────────

function getGeminiPriority(name) {
  const n = name.toLowerCase();

  let tier;
  if (n.includes("flash-lite") || n.includes("flash-8b")) tier = 50;
  else if (n.includes("flash")) tier = 100;
  else if (n.includes("pro")) tier = 500;
  else tier = 300;

  const vmatch = n.match(/gemini-(\d+(?:\.\d+)?)/);
  const version = vmatch ? parseFloat(vmatch[1]) : 0;

  return tier + version;
}

function isGeminiChatModel(rawName, supportedMethods) {
  const name = rawName.toLowerCase();

  if (!name.startsWith("gemini-")) return false;

  // Doit supporter la génération de contenu (exclut embeddings, aqa, etc.)
  const methods = Array.isArray(supportedMethods) ? supportedMethods : [];
  if (!methods.includes("generateContent")) return false;

  // On exclut les modèles non-chat / spécialisés
  const excluded = [
    "embedding",
    "aqa",
    "image-generation",
    "tts",
    "live",
    "native-audio",
    "bison", // anciens PaLM
    "gecko",
    // Modèles dédiés à la génération d'IMAGE (pas du chat texte/vision)
    "flash-image",
    "pro-image",
    // Modèles robotique (pas du chat)
    "robotics",
    // Variantes "custom tools" spécialisées (ex: gemini-3.1-pro-preview-customtools)
    "customtools",
  ];
  if (excluded.some((kw) => name.includes(kw))) return false;

  // On exclut les alias datés / versionnés spécifiques pour ne garder que les
  // alias stables : gemini-2.0-flash ✓, gemini-2.0-flash-001 ✗, gemini-1.5-pro-002 ✗
  if (/-\d{3,4}$/.test(name)) return false;

  return true;
}

async function listGeminiModels(geminiKey) {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${geminiKey}&pageSize=200`
  );

  if (!r.ok) {
    throw new Error(`Gemini /v1beta/models returned ${r.status}`);
  }

  const data = await r.json();
  const all = Array.isArray(data?.models) ? data.models : [];

  return all
    .map((m) => {
      const rawName = (m?.name || "").replace(/^models\//, "");
      return { name: rawName, methods: m?.supportedGenerationMethods };
    })
    .filter(({ name, methods }) => name && isGeminiChatModel(name, methods))
    .map(({ name }) => name)
    .sort((a, b) => getGeminiPriority(a) - getGeminiPriority(b));
}

// ─────────────────────────────────────────────────────────────────────
// Handler
// ─────────────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST only" });
  }

  if (req.headers["x-proxy-token"] !== process.env.PROXY_TOKEN) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { model = "gemini-2.0-flash-exp", payload, action } = req.body || {};

  // ── Discovery : lister les modèles OpenAI chat dispos
  if (action === "list-openai-models") {
    const openAIKey = process.env.OPENAI_API_KEY;
    if (!openAIKey) {
      return res.status(500).json({ error: "Missing OPENAI_API_KEY" });
    }
    try {
      const models = await listOpenAIModels(openAIKey);
      return res.status(200).json({ models });
    } catch (err) {
      return res.status(502).json({
        error: "OpenAI discovery failed",
        detail: String(err?.message || err),
      });
    }
  }

  // ── Discovery : lister les modèles OpenAI image dispos
  if (action === "list-openai-image-models") {
    const openAIKey = process.env.OPENAI_API_KEY;
    if (!openAIKey) {
      return res.status(500).json({ error: "Missing OPENAI_API_KEY" });
    }
    try {
      const models = await listOpenAIImageModels(openAIKey);
      return res.status(200).json({ models });
    } catch (err) {
      return res.status(502).json({
        error: "OpenAI image discovery failed",
        detail: String(err?.message || err),
      });
    }
  }

  // ── Discovery : lister les modèles Gemini dispos
  if (action === "list-gemini-models") {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return res.status(500).json({ error: "Missing GEMINI_API_KEY" });
    }
    try {
      const models = await listGeminiModels(geminiKey);
      return res.status(200).json({ models });
    } catch (err) {
      return res.status(502).json({
        error: "Gemini discovery failed",
        detail: String(err?.message || err),
      });
    }
  }

  if (!payload) {
    return res.status(400).json({ error: "Missing payload" });
  }

  const provider = detectProvider(model);

  // ── Route Gemini (passthrough)
  if (provider === "gemini") {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: "Missing GEMINI_API_KEY" });
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const text = await r.text();
    return res.status(r.status).send(text);
  }

  // ── Route OpenAI Image
  if (provider === "openai-image") {
    const openAIKey = process.env.OPENAI_API_KEY;
    if (!openAIKey) {
      return res.status(500).json({ error: "Missing OPENAI_API_KEY" });
    }

    const openAIBody = geminiPayloadToOpenAIImage(model, payload);

    const r = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openAIKey}`,
      },
      body: JSON.stringify(openAIBody),
    });

    if (!r.ok) {
      const body = await r.text();
      return res.status(r.status).send(body);
    }

    const data = await r.json();
    const geminiShaped = openAIImageResponseToGemini(data);
    return res.status(200).json(geminiShaped);
  }

  // ── Route OpenAI Chat
  const openAIKey = process.env.OPENAI_API_KEY;
  if (!openAIKey) {
    return res.status(500).json({ error: "Missing OPENAI_API_KEY" });
  }

  const openAIBody = geminiPayloadToOpenAI(model, payload);

  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${openAIKey}`,
    },
    body: JSON.stringify(openAIBody),
  });

  if (!r.ok) {
    const body = await r.text();
    return res.status(r.status).send(body);
  }

  const data = await r.json();
  const geminiShaped = openAIResponseToGemini(data);
  return res.status(200).json(geminiShaped);
}
