# Pocket Plant Proxy

Proxy Vercel pour l'app **Plant Pocket**. Route les appels IA vers :

- **Gemini** (Google GenerativeLanguage v1beta) — provider par défaut.
- **OpenAI Chat** (`/v1/chat/completions`) — fallback quand le nom du modèle
  commence par `gpt-`, `o3`, `o4` ou `chatgpt-`.
- **OpenAI Image** (`/v1/images/generations`) — fallback image quand le nom
  commence par `gpt-image-` ou `dall-e-`.

Les réponses sont réencapsulées au format Gemini pour que l'app consomme
une structure unique côté client (`candidates[0].content.parts[*]`).

## Endpoints

### `POST /api/gemini`

Body : `{ model, payload }` — schéma Gemini standard.

Body : `{ action: 'list-gemini-models' }` — discovery Gemini triée par coût.

Body : `{ action: 'list-openai-models' }` — discovery OpenAI chat triée par coût.

Body : `{ action: 'list-openai-image-models' }` — discovery OpenAI image triée par coût.

Header requis : `x-proxy-token: <PROXY_TOKEN>`.

## Env vars Vercel

À définir dans le dashboard Vercel du projet (Settings → Environment Variables) :

| Clé | Valeur |
|---|---|
| `GEMINI_API_KEY` | Clé Google AI Studio (obligatoire) |
| `OPENAI_API_KEY` | Clé OpenAI (optionnelle, nécessaire uniquement si tu appelles un modèle `gpt-*`, `o3-*`, `dall-e-*` via ce proxy) |
| `PROXY_TOKEN` | Secret partagé avec l'app. Doit être identique à `EXPO_PUBLIC_GEMINI_PROXY_TOKEN` dans le `.env` / EAS secrets de Plant Pocket |

## Déploiement

Repo GitHub : [`github.com/poolstudioapps/pocketplant`](https://github.com/poolstudioapps/pocketplant).

1. Créer un nouveau projet Vercel → "Import from GitHub" → sélectionner ce repo.
2. Framework preset : **Other** (Vercel détecte automatiquement les fonctions `api/*`).
3. Ajouter les trois env vars ci-dessus (Production + Preview + Development).
4. Déployer.

Vercel expose alors `https://pocketplant-proxy.vercel.app/api/gemini` (ou
l'alias que tu choisis). C'est cette URL qui va dans le `.env` de l'app :

```
EXPO_PUBLIC_GEMINI_PROXY_URL=https://<ton-projet>.vercel.app/api/gemini
EXPO_PUBLIC_GEMINI_PROXY_TOKEN=<même valeur que PROXY_TOKEN côté Vercel>
```
