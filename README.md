<p>
  <img src="./public/android-chrome-512x512-light.png" alt="Couchy" width="128" />
</p>

# Couchy

A local-first, self-hosted AI image gallery, character organization system, and prompt orchestration studio. Couchy connects directly to your [ComfyUI](https://github.com/comfyanonymous/ComfyUI) instance and an optional OpenAI-compatible Local LLM to generate, organize, tag, and explore images with full metadata provenance.

Repository: **[https://github.com/adampdxdotcom/Couchy](https://github.com/adampdxdotcom/Couchy)**

---

## Overview

Couchy bridges raw ComfyUI output folders and an organized creative studio—letting you curate historical renders, manage multi-LoRA character rosters, inspect workflow dependencies, track Civitai post & LoRA engagement, and run single-shot or multi-shot generations across desktop and mobile.

> **Supported Models (Krea 2 & 4x ESRGAN Only)**: Couchy **only** uses **Krea 2** (`Krea2 Turbo`) for image generation and **`4x` ESRGAN** for upscaling. There is **no support** for any other models and **no planned support** for other models. Couchy's built-in workflow is based on the standard ComfyUI Krea 2 template—if you have that template running with its suggested models (plus `4x` ESRGAN), Couchy will work out of the box.

- **Read-Only & Non-Destructive**: Primary ComfyUI output and model folders are mounted read-only (`:ro`). Original files are never renamed, relocated, or modified.
- **Content-Addressed Tracking**: Images are tracked by file hash, so ratings, favorites, tags, collections, notes, **Series Stacks**, and character links stay intact even if files move.
- **Embedded Metadata & Local AI**: Extracts embedded PNG workflows and prompts automatically, with built-in local ONNX visual tagging + Face Scan and optional OpenAI-compatible Local LLM support.
- **Optional Built-In Login**: Runs open by default on trusted local networks (`AUTH_ENABLED=false`), or enable built-in admin login (`AUTH_ENABLED=true`) with first-visit browser setup, 30-day `HttpOnly` session cookies, and password/session controls under **System &rarr; Account**.
- **Built-In User Manual & Ask the Docs**: Every guide below is rendered live inside **System &rarr; Help** and searchable via your Local LLM.

---

## AI Development Note

The concept, UI workflows, and all features in Couchy were designed and directed by the author, and the codebase was 100% vibe-coded using **Gemini 3.8 Flash**, **Gemini 3.1 Pro**, and primarily **Gemini Neon**. Everything is actively used and tested on real local hardware, and bug reports, audits, and pull requests are welcome.

---

## User Manual

Browse by topic on GitHub, or open **System &rarr; Help** inside Couchy to read the full stitched manual:

| Chapter | Covers |
|---|---|
| [Workspace Overview & Navigation](./docs/getting-started.md) | Core design principles, 6 workspaces, Status Pill & Message Center |
| [Quick Gen Box & Agent](./docs/quick-gen-and-agent.md) | `@Mention` pills, multi-character (up to 2) & automatic duo mode, Face Scan, 1MP interrogation, Civitai URL import, Agent `x1` & `x2–x8` sets |
| [Gallery, Inspector & Series Stacks](./docs/gallery-and-inspector.md) | Filters, bulk curation, Iterative Stacks vs. Multi-Shot Sets, chronological arrow nav, Loupe & Split Compare |
| [Characters & Generation Studio](./docs/characters-and-studio.md) | Character roster, portrait framing, portrait analysis, Assisted Identification & batch studio |
| [LoRAs, Models, Presets & Downloader](./docs/loras-models-and-downloader.md) | LoRA & Base Model explorers, LoRA Presets, metadata enrichment, Civitai/HF downloader & Early Access |
| [Civitai Integration](./docs/civitai-integration.md) | Civitai workspace tab (**Model Upload** / **Edit Existing**, **Articles**, **Showcase**, **Buzz**, **Schedule**, **Growth**, **Model Stats**, **Insights** analytics digest, and **Advisor** live-data chat & saved performance overviews), draft/direct/scheduled image post sharing, auto-share eligibility, activity sync & manual linking |
| [Workflows & System Administration](./docs/workflows-and-system.md) | Structured Krea 2 Node Editor, validation tests, System & export metadata switches, all 8 System tabs, plus **Account** when login is enabled |
| [Keyboard Shortcuts & Hotkeys](./docs/keyboard-shortcuts.md) | Inspector, Gallery, and Quick Gen Box hotkeys |
| [Troubleshooting](./docs/troubleshooting.md) | Common runtime issues including missing live render progress percentages and login/password reset or reverse-proxy troubleshooting |
| [Configuration & Technical Reference](./docs/technical-reference.md) | Full `docker-compose.yml`, `extra_model_paths.yaml`, **Authentication & Login (`AUTH_ENABLED`)**, Agent prompt contracts, architecture & backups |

---

## Quick Start (Docker)

### Prerequisites

- Docker and Docker Compose ([Docker Engine](https://docs.docker.com/engine/install/))
- A running [ComfyUI](https://github.com/comfyanonymous/ComfyUI) instance (`comfy-core >= 0.43.0`) configured for **Krea 2**:
  - **Custom node**: **`rgthree-comfy`** *(for `Power Lora Loader (rgthree)` — installable via ComfyUI Manager)*
  - **Core nodes**: `ResolutionSelector`, `ComfySwitchNode`, and `TextGenerate` *(included in `comfy-core >= 0.43.0`)*
  - **Models**: A Krea 2 UNET/diffusion model, **`qwen3vl_4b_fp8_scaled.safetensors`** (CLIP), **`qwen_image_vae.safetensors`** (VAE), and **`4x-ESRGAN.pth`** (upscaler)
- *(Optional)* An NVIDIA GPU with NVIDIA Container Toolkit for GPU-accelerated ONNX visual tagging
- *(Optional)* Any OpenAI-compatible Local LLM server (**Ollama**, **llama.cpp**, **KoboldCpp**, **vLLM**, **LM Studio**, **TabbyAPI**, or custom `/v1` proxies)

### 1. Clone or Update

```bash
git clone https://github.com/adampdxdotcom/Couchy.git
cd Couchy
```

*To update an existing installation:* `git pull origin main`

### 2. Configure `.env` & `docker-compose.yml`

```bash
cp .env.example .env
cp docker-compose.yml.example docker-compose.yml
```

Edit `.env` to match your ComfyUI/LLM URLs and optional API keys, and update the left-hand host paths in `docker-compose.yml` for your ComfyUI `output` and `models` directories. *(See [Configuration & Technical Reference](./docs/technical-reference.md) for the complete `docker-compose.yml` and ComfyUI `extra_model_paths.yaml` snippets.)*

> **Security & Optional Login**: Couchy includes a built-in admin login system that is off by default (`AUTH_ENABLED=false`) for frictionless local and trusted-LAN use. To require sign-in, set `AUTH_ENABLED=true` in `.env` and restart—on first visit you will create your admin account in the browser (or pre-seed/reset it via `AUTH_ADMIN_USERNAME` and `AUTH_ADMIN_PASSWORD`, then clear `AUTH_ADMIN_PASSWORD` if you want password changes made in **System &rarr; Account** to persist across restarts). Sessions stay signed in for 30 days using an `HttpOnly` cookie, and toggling `AUTH_ENABLED` back to `false` restores open access without deleting any accounts or library data. If exposing Couchy beyond a trusted LAN, always pair login with HTTPS via a reverse proxy or Tailscale/VPN.

### 3. Build & Start

```bash
docker compose up -d --build
```

Open `http://localhost:9980` in your browser (or inspect logs with `docker compose logs -f couchy`).

---

## Environment Variables

| Variable | Default in Container | Description |
|---|---|---|
| `PORT` | `8080` | Internal HTTP server port |
| `COMFYUI_URL` | `http://comfyui:8188` | ComfyUI HTTP endpoint (`http://host.docker.internal:8188` on host) |
| `LOCAL_LLM_URL` | `http://host.docker.internal:11434/v1` | OpenAI-compatible `/v1` endpoint (`LM_STUDIO_URL` & `LLM_BASE_URL` aliases supported) |
| `LOCAL_LLM_API_KEY` | *(Optional)* | Server-side Bearer token for authenticated LLM endpoints (`LLM_API_KEY` also supported) |
| `COMFYUI_OUTPUT_DIR` | `/data/output` | Read-only mount of ComfyUI output directory |
| `COMFYUI_MODELS_DIR` | `/data/models` | Read-only mount of ComfyUI models directory |
| `DATABASE_PATH` | `/app/data/gallery.db` | Persistent SQLite database path |
| `THUMBNAIL_PATH` | `/data/thumbnails` | Cached WebP thumbnails directory |
| `BACKUP_PATH` | `/app/data/backups` | SQLite backup snapshots directory |
| `LOGS_DIR` | `/app/data/logs` | Rotating server logs (`couchy.log`, 5 MB &times; 2) |
| `DOWNLOADS_DIR` | `/downloads` | Target directory for downloaded models |
| `CIVITAI_API_KEY` | *(Optional)* | Civitai API token for search, metadata, downloads, draft sharing, model uploading/editing, and performance/activity sync |
| `HF_API_TOKEN` | *(Optional)* | Hugging Face token for gated downloads |
| `AUTH_ENABLED` | `false` | Set to `true` to enable built-in admin login with 30-day `HttpOnly` session cookies |
| `AUTH_ADMIN_USERNAME` | *(Optional)* | Pre-seed or override the admin username when `AUTH_ENABLED=true` (defaults to `admin` if `AUTH_ADMIN_PASSWORD` is set) |
| `AUTH_ADMIN_PASSWORD` | *(Optional)* | Pre-seed or reset the admin password on startup (min 8 chars; leave blank to create the account in the browser on first visit) |

---

## Tested & Developed On

Couchy is actively developed and tested on a two-machine home setup:

- **Primary Host (Couchy + ComfyUI):** Intel Core i9-12900K, 128 GB RAM, NVIDIA RTX 3080 (12 GB VRAM)
- **Local LLM Server (LAN):** Apple M1 Max (32 GB unified memory) running **Qwen 3.5 32B MoE** via **LM Studio** for Agent chat, multi-shot prompt expansion, and Vision interrogation

> **LLM Backend Note**: Couchy targets standard OpenAI-compatible `/v1` endpoints, but **LM Studio is the only LLM backend that has been directly tested**. Other compatible servers (Ollama, llama.cpp, vLLM, KoboldCpp, etc.) are supported via the OpenAI-compatible API, though minor quirks may exist.

### Base Requirements (Couchy Only)

*These are the requirements for running the Couchy container itself, separate from ComfyUI and your Local LLM (which can run on the same machine or another host on your LAN):*

- **Runtime:** Docker & Docker Compose (Linux `x86_64` / `arm64`, macOS, or Windows via WSL2) — or Node.js 22+ if running natively
- **CPU:** 2+ cores for gallery browsing, metadata indexing, and thumbnails; **4+ cores recommended** if using the optional built-in Visual Tagger (`wd-vit-tagger-v3`) or Face Scan (InsightFace) on CPU
- **RAM:** **1 GB** baseline for gallery, SQLite, and WebP thumbnail generation; **2–4 GB** recommended if enabling the optional local ONNX Visual Tagger and Face Scan pipelines
- **GPU:** **Not required** for Couchy itself (ONNX tagging and face scanning run on CPU by default, with optional NVIDIA GPU passthrough)
- **Disk Space:** ~1–2 GB for the container image and optional ONNX models (~550 MB combined), plus ~150–400 MB per 10,000 images for the WebP thumbnail cache, SQLite backups, and any models downloaded via the Model Manager
- **ComfyUI & LLM:** Sized to your own workflow — Couchy only needs HTTP/WebSocket access to ComfyUI, read-only mounts of ComfyUI's `output` and `models` folders, and an optional OpenAI-compatible `/v1` LLM endpoint

---

## License

MIT License. See [LICENSE](LICENSE) for details.
