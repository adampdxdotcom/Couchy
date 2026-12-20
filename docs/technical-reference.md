# Configuration & Technical Reference

## Docker Compose & Volume Mounts

Copy `docker-compose.yml.example` to `docker-compose.yml` and point the left-hand host volume paths to your local ComfyUI output and models folders:

```yaml
services:
  couchy:
    build: .
    container_name: couchy
    restart: unless-stopped
    user: "${UID:-1000}:${GID:-1000}"
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    ports:
      # Bound to localhost by default for safety; change to "9980:8080" for LAN access (enable AUTH_ENABLED=true if exposed)
      - "127.0.0.1:9980:8080"
    env_file:
      - .env
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes:
      # Adjust host paths (left side) to your local system paths:
      - /path/to/comfyui/output:/data/output:ro
      - /path/to/comfyui/models:/data/models:ro
      - /path/to/data/thumbnails:/data/thumbnails
      - ./gallery-data:/app/data
      - ./model-downloads:/downloads

    # Optional: Uncomment for NVIDIA GPU acceleration on the built-in ONNX visual tagger
    # deploy:
    #   resources:
    #     reservations:
    #       devices:
    #         - driver: nvidia
    #           count: all
    #           capabilities: [gpu]

    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://localhost:8080/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
```

> **Port Mapping**: Bound to localhost (`127.0.0.1:9980:8080`) by default so the container is not accidentally exposed on all interfaces. To access Couchy from other devices on your LAN, change it to `"9980:8080"` (or bind your specific LAN/VPN IP) and consider enabling `AUTH_ENABLED=true`.
>
> **Security & Network Exposure**: Couchy runs with login disabled by default (`AUTH_ENABLED=false`) for frictionless local and trusted-LAN setups. Set `AUTH_ENABLED=true` in `.env` to require an admin login backed by 30-day `HttpOnly` session cookies—create the admin account on first visit, or pre-seed/reset it with `AUTH_ADMIN_USERNAME` and `AUTH_ADMIN_PASSWORD`. Toggling `AUTH_ENABLED` off never deletes accounts or library data. Do not expose unencrypted HTTP directly to the public internet; use HTTPS via a reverse proxy or Tailscale/VPN.

## ComfyUI `extra_model_paths.yaml` (For Downloaded Models)

Downloaded models are written into `./model-downloads` (`/downloads` in the container) using standard ComfyUI subfolders. To let ComfyUI discover them alongside your main models directory, add this block to `extra_model_paths.yaml` in your ComfyUI root:

```yaml
couchy_downloads:
    # Absolute path on your host to Couchy's model-downloads directory
    base_path: /path/to/Couchy/model-downloads/

    # Standard checkpoints (.safetensors / .ckpt)
    checkpoints: checkpoints/

    # Modern DiT / UNET / GGUF base models (Flux, Wan, Qwen, Chroma, HiDream, etc.)
    diffusion_models: |
        diffusion_models/
        unet/
    unet: |
        unet/
        diffusion_models/

    # Text encoders (CLIP-L, CLIP-G, T5-XXL, UMT5, Qwen2.5-VL, GGUF CLIPs)
    clip: |
        clip/
        text_encoders/
    text_encoders: |
        text_encoders/
        clip/

    # LoRAs, VAEs, ControlNets, Upscalers, and Embeddings
    loras: loras/
    vae: vae/
    controlnet: controlnet/
    upscale_models: upscale_models/
    embeddings: embeddings/
```

- Subfolders inside `model-downloads` are created automatically on first download, or you can pre-create them to prevent startup warnings:
  ```bash
  mkdir -p ./model-downloads/{loras,checkpoints,diffusion_models,unet,text_encoders,clip,vae,controlnet,upscale_models,embeddings}
  ```
- Restart ComfyUI once after editing `extra_model_paths.yaml` (or press **`R`** in the ComfyUI web UI to refresh node lists after downloads complete).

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
| `CIVITAI_API_KEY` | *(Optional)* | Civitai API token for search, metadata, authenticated downloads, draft sharing, model uploading/editing, and performance/activity sync |
| `HF_API_TOKEN` | *(Optional)* | Hugging Face token for gated downloads |
| `AUTH_ENABLED` | `false` | Set to `true` to require built-in login across all API routes and media endpoints |
| `AUTH_ADMIN_USERNAME` | *(Optional)* | Admin username used with `AUTH_ADMIN_PASSWORD` bootstrap (defaults to `admin` when password is set) |
| `AUTH_ADMIN_PASSWORD` | *(Optional)* | Optional startup bootstrap/reset password (min 8 chars); leave blank for one-time browser setup |
| `TRUST_PROXY` | `false` | Optional Express `trust proxy` setting for reverse proxies (e.g., `1` for one proxy hop, or `loopback, 172.16.0.0/12`) |

## Authentication, User Accounts & Security

Couchy includes an optional single-admin login system built on SQLite `users` (with a `role` column ready for future multi-user permissions) and `user_sessions` tables.

- **Off by Default (`AUTH_ENABLED=false`)**: Existing local and trusted-LAN installs continue working without a login screen.
- **Enabling Login (`AUTH_ENABLED=true`)**:
  - **First-Visit Setup (Default)**: Leave `AUTH_ADMIN_PASSWORD` blank in `.env` and restart Couchy. Your first visit opens a one-time **Create Admin Account** screen (username 2–32 characters; password at least 8 characters) that locks immediately once claimed.
  - **`.env` Bootstrap / Password Reset**: Set `AUTH_ADMIN_USERNAME` (defaults to `admin`) and `AUTH_ADMIN_PASSWORD` (at least 8 characters) in `.env` and restart to pre-seed the admin account or reset a forgotten password. Remove `AUTH_ADMIN_PASSWORD` from `.env` afterward if you want future password changes made in **System &rarr; Account** to persist across container restarts.
- **Sessions, Rate Limiting & Reverse Proxies**: Passwords are stored as salted `scrypt` hashes with constant-time verification, and failed login/setup attempts are rate-limited to **15 attempts per 15 minutes per client IP** (using the direct socket address unless `TRUST_PROXY` is explicitly configured). Signed-in browsers receive a **30-day `HttpOnly` `couchy_session` cookie** whose SHA-256 hash is verified on every request. Over HTTPS the cookie is automatically marked `Secure; SameSite=None; Partitioned` (falling back to `SameSite=Lax` over plain LAN HTTP), and cross-site mutation requests (`POST`/`PUT`/`PATCH`/`DELETE`) are blocked—when running behind a reverse proxy, set `TRUST_PROXY=1` (or your proxy subnet/CIDR) and forward `Host`/`X-Forwarded-Host` and `X-Forwarded-Proto: https`.
- **User Account Controls**: When signed in, your username appears in the top-right status dropdown with **Account** and **Sign Out** shortcuts. Open **System &rarr; Account** to change your password (which immediately revokes all other sessions), sign out other devices, or sign out of the current browser.
- **Docker Healthcheck**: While signed out with `AUTH_ENABLED=true`, `GET /api/health` returns only `{ "status": "ok", "authEnabled": true }` so Docker healthchecks keep passing without exposing library counts or paths.
- **Non-Destructive Toggle**: Setting `AUTH_ENABLED=false` restores open access without deleting any user accounts or library data; re-enabling `AUTH_ENABLED=true` later restores login with your existing account intact.

## Customizing Agent Prompts

If you edit prompts under **System &rarr; Agent**, keep these built-in contracts in mind:

- **Primary Agent System Prompt**: Sent on every **Agent** turn (`x1` and `x2`–`x8`) and every batch expansion. Expects `<proposed_prompt>` in `x1` mode, `<proposed_concept>` in `x2`–`x8` mode, and optional `<selected_loras>` / `<selected_preset>` tags for auto-attaching non-character `@mention` LoRAs or a saved Preset.
- **Batch Expansion Instructions**: Appended after the Primary prompt when expanding **Multi-Shot Set** concepts or Generation Studio **Photo Set Themes** into `{count}` `<shot_1>...</shot_{count}>` tags (`4096` max tokens, `90s` timeout).
- **Automatic Runtime Context**: Automatically injects character bio/physical guides, attached LoRA descriptions, available `@mention` LoRAs and Presets, and long-thread anchor recall beyond the 10-message chat window.

## Technical Architecture

Couchy runs as a single Node.js service (React + TypeScript + Tailwind CSS frontend; Express + TypeScript backend with **SQLite WAL** via `better-sqlite3`):

- **ComfyUI Compilation & Poller**: Connects to ComfyUI REST + `/ws` to track progress and index completed PNGs. Compiles Krea 2 API graphs (`#49` resolution selector, `#50` Power Lora Loader, `#30_27` trigger concatenation, `#30_3` KSampler seed & Quick Gen steps override, and inline `4x` ESRGAN `#51`–`#54` upscaling).
- **Local ONNX Pipelines (`onnxruntime-node`)**:
  - **Visual Keyword Tagger**: `wd-vit-tagger-v3` (`data/local_models/wd-vit-tagger-v3`, `0.22` general / `0.18` compound thresholds for text fallback; also serves as an uncensored nudity/exposure audit during Vision interrogation).
  - **Face Scan**: InsightFace **SCRFD (`det_10g.onnx`)** 5-point landmark alignment + **ArcFace (`w600k_r50.onnx`)** 512-D embeddings (`data/local_models/insightface-buffalo-l`, cached in `character_face_embeddings` with `0.38` default cosine threshold).
- **Local LLM Proxy**: Server-side `/v1/models` and `/v1/chat/completions` client (plus LM Studio `/api/v0/models` vision detection) with `90s` interrogation/expansion timeouts and ranked cross-chapter User Manual retrieval for **Ask the Docs**.
- **Civitai Integration (Downloader, URL Import, Model Uploader/Editor, Showcase, Buzz, Telemetry, Insights, Advisor & Activity Sync)**: Queries `civitai.com` and `civitai.red` REST APIs for model search, hash/URL lookup, link healing, creator upload discovery, and Krea 2 image/post prompt+LoRA import; enriches creator models via authenticated tRPC (`model.getAll` / `model.getById`) for collect and on-site generation counts; posts deterministic private drafts (`publish: false`) or direct/scheduled posts via Civitai MCP + `post.update` with in-memory multi-LoRA metadata injection; uploads/schedules new LoRA models and versions or edits existing Draft/Scheduled/Published models, versions, rich-text posts, and appended sample images via server-side Civitai tRPC + presigned multipart uploads; and runs a **15-minute background sync** (gated by `civitai_activity_notifications_enabled`) plus cooldown-gated telemetry collectors (daily Buzz generation compensation, Buzz transaction buckets, Creator Score, earn potential, and optional `/api/v1/creator/engagement` views). The **Insights** tab computes a deterministic SQLite analytics digest (conversion ratios, per-image post resonance, WD-ViT visual tag lift, 48h post-to-download lift with 7-day launch-decay exclusion, and Creator Score growth history), while the **Advisor** tab pairs on-demand **Performance Overviews** (`civitai_analytics_briefs`) side-by-side with a standalone **Live Data Chat** (`civitai_advisor_chat_messages`) backed by fresh local digests and read-only SQLite lookup tools.
- **In-Memory Export Metadata Injection**: Single downloads (`GET /api/images/:id/file?download=1`) and ZIP exports (`POST /api/images/export-zip`) stream original read-only files directly when both `insert_couchy_metadata_on_export` and `insert_civitai_metadata_on_export` are `0` (default). When enabled, Couchy injects metadata in-memory—performing lossless PNG `tEXt`/`iTXt` chunk insertion (`XML:com.adobe.xmp`, `couchy`, and/or `parameters`) without re-encoding pixels or stripping ComfyUI chunks, and merging XMP + EXIF (`Software`, `ImageDescription`, `UserComment`) via `sharp` for JPEG/WebP.
- **Optional Authentication (`AUTH_ENABLED=true`)**: Uses SQLite `users` (with a `role` column ready for future multi-user permissions) and `user_sessions` tables. Passwords are stored as salted `scrypt` hashes, and browsers receive a 30-day `HttpOnly` `couchy_session` cookie whose SHA-256 hash is verified per request. When enabled and signed out, all `/api/*` routes return `401 AUTH_REQUIRED` except `/api/auth/*` and `GET /api/health` (which returns a minimal `{ status: "ok", authEnabled: true }` payload so Docker healthchecks keep passing without exposing library counts or paths). Users can change their password or revoke other active sessions under **System &rarr; Account** or from the top-right status dropdown.
- **Core SQLite Domain Groups**:
  - *Images & Metadata*: `images`, `image_metadata`, `image_loras`, `image_models`, `image_visual_tags`, `image_workflows`, `image_civitai_drafts`
  - *Series & Generations*: `image_series`, `image_series_items`, `generation_batches`, `generation_items`, `reproduction_jobs`
  - *Curation & Characters*: `ratings`, `tags`, `image_tags`, `collections`, `collection_images`, `saved_searches`, `characters`, `character_aliases`, `character_loras`, `character_workflows`, `character_face_embeddings`, `image_characters`
  - *Models, Civitai Telemetry, Auth & System*: `models`, `civitai_model_metric_snapshots`, `civitai_model_version_metric_snapshots`, `civitai_creator_metric_snapshots`, `civitai_leaderboard_snapshots`, `civitai_post_metric_snapshots`, `civitai_buzz_compensation_daily`, `civitai_buzz_report_buckets`, `civitai_creator_score_snapshots`, `civitai_earn_potential_snapshots`, `civitai_engagement_snapshots`, `civitai_telemetry_collector_state`, `civitai_analytics_briefs`, `civitai_advisor_chat_messages`, `civitai_showcase_schedules`, `lora_presets`, `lora_preset_items`, `download_jobs`, `downloaded_model_copies`, `pending_lora_character_tasks`, `workflows`, `workflow_mappings`, `prompt_templates`, `lm_studio_settings`, `lm_studio_prompt_templates`, `app_settings`, `scan_jobs`, `users`, `user_sessions`, `schema_migrations`

## Backup, Restore & Maintenance

1. **Database Snapshots**: Create integrity-checked (`PRAGMA integrity_check`) SQLite snapshots under **System &rarr; Database**.
2. **Annotation Export**: Export/import portable JSON backups of all ratings, favorites, rejections, notes, tags, collections, characters, and portrait crops.
3. **Automatic Migrations**: Updating via `git pull && docker compose up -d --build` applies schema migrations automatically on startup without touching existing records.
