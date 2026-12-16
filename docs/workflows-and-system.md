# Workflows & System Administration

## Workflows & Structured Node Editor

*Compatibility note: Workflow compilation and inline `4x` ESRGAN upscaling target **Krea 2** ComfyUI API workflows.*

- **Import & Node Mapping**: Import API or visual workflow JSONs, set a **System Default**, and map prompt, model, LoRA, resolution, and seed slots.
- **Structured Editor vs. Raw JSON**: Search nodes by title, ID, or class type to edit parameters (`Prompt`, `Sampler`, `Steps`, `CFG`, `Resolution`, `Seed`) and interactive `rgthree` **Power Lora Loader** slots in structured controls, or switch to **Raw JSON** with live validation.
- **Validation, Test Runs & Export**: Checks referenced model availability (`Exact Match`, `Available`, `Missing`), runs live **Run Workflow** tests tracked in **Workflow Reproduction History**, and exports cleaned API JSON.

## System Administration & In-App Help

The **System** workspace includes six top workspace preference switches—**Save Uploaded Prompt Images (1MP)**, **Save Civitai Import Images (1MP)** (controlling **Quick Gen Box** `Inspo` Step 1 archiving), **Share 0-Character Images (Civitai)** *(**Off** by default)*, **Civitai Activity Notifications** *(**On** by default)*, **Insert Couchy Metadata on Export** *(**Off** by default)*, and **Insert Civitai Metadata on Export** *(**Off** by default)*—alongside 8 core tabs (plus an **Account** tab when login is enabled via `AUTH_ENABLED=true`):

1. **Search**: Enable/disable local visual keyword tagging, switch **CPU vs. NVIDIA GPU**, adjust confidence threshold, and **Pause / Resume**, **Scan Unindexed**, or **Rescan All**.
2. **Quick Gen & Pills**: Toggle the **Quick Gen Box**, **Gallery Pill Colors**, and per-type `@mention` insertion rules (Characters, Base Models, LoRAs).
3. **Stats**: Adjustable **Day / Week / Month / Year** generation activity charts (excluding uploaded `Inspo` references), **Storage Usage** breakdowns for ComfyUI assets and local Couchy storage, and **Library Usage & Random Roll Rankings** across **Characters**, **Base Models**, and **LoRAs by Type** (showing totals, `#1` leaders, roll eligibility, usage vs. roll-score sorting, and baseline roll odds).
4. **Agent**: Choose Local LLM endpoint presets, test **Vision vs. Text-Only** capabilities, and edit or reset the **Primary Agent System Prompt** and **Batch Expansion Instructions** (**Editorial Variety**, **Storyboard Arc**, **Lookbook Angles**).
5. **ComfyUI**: Test your ComfyUI connection, inspect active paths, and enable **Auto-Clean Copied Downloads** (safely removes duplicate files from Couchy's downloads folder once verified identical inside your read-only ComfyUI models folder).
6. **Database**: Create integrity-verified SQLite backups and export/import portable JSON annotation backups.
7. **Metadata**: Run **Incremental Scan** or **Rebuild Machine Metadata** (re-parses embedded PNG metadata while preserving all user annotations) and review **Scan History**.
8. **Help**: Live searchable User Manual stitched from `docs/*.md` with chapter-grouped section jumps, reload, code-block copy buttons, and a conditional **Ask the Docs** sidebar when the Local LLM is online.
9. **Account** *(visible when `AUTH_ENABLED=true`)*: Displays your signed-in username and role, lets you change your password (minimum 8 characters—automatically signs out all other active browser sessions), revoke other devices via **Sign Out Other Devices**, or **Sign Out** of the current browser (also reachable from the top-right status dropdown). *Note: If `AUTH_ADMIN_PASSWORD` is left set in `.env`, restarting Couchy re-syncs your password to that `.env` value—remove it from `.env` after a one-time bootstrap or password reset so changes made here persist across restarts. See [Authentication, User Accounts & Security](./technical-reference.md#authentication-user-accounts--security).*

## Export Metadata Switches (Downloads & ZIP)

Both export switches in the **System** top bar default to **Off**. When both are **Off**, single-image downloads and **`ZIP`** exports stream the original file from disk byte-for-byte with only its existing ComfyUI metadata. When either switch is **On**, Couchy injects metadata **in-memory** on download/ZIP export (typically ~1–3 KB added) without modifying your read-only source files on disk—using lossless chunk insertion on PNGs (no pixel re-encoding, preserving original ComfyUI `prompt`/`workflow` chunks) and XMP/EXIF merging on JPEG/WebP files:

- **Insert Couchy Metadata on Export** *(**Off** by default)*:
  - Embeds a standard Adobe **XMP** packet (`XML:com.adobe.xmp` on PNG; XMP + EXIF `Software`/`ImageDescription` on JPEG/WebP) recognized by Apple Photos, Adobe Lightroom, Immich, and macOS/Windows file browsers—containing star **Rating** (`1–5`), **Favorite** label, **CreateDate**, **Description** (user notes + positive prompt), and deduplicated **Keywords** (confirmed characters, custom tags, collections, and LoRA display names).
  - On PNGs, also embeds a compact structured **`couchy`** JSON text chunk (`version: 1`) capturing rating, favorite flag, notes, confirmed characters, tags, collections, Base Model, LoRA names/nicknames/strengths, and published Civitai URL (if shared).
- **Insert Civitai Metadata on Export** *(**Off** by default)*:
  - Embeds a Civitai/A1111-compatible **`parameters`** block (PNG `parameters` text chunk; EXIF `UserComment` on JPEG/WebP) containing positive/negative prompts, sampler/scheduler/steps/CFG/seed/size, **`Civitai resources`** (Base Model and LoRA version IDs with strengths), **`Hashes`**, and **`Lora hashes`** so manually uploaded exports auto-link every model and LoRA on Civitai.
