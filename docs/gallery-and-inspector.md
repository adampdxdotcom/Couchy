# Gallery, Inspector & Series Stacks

## Gallery, Filtering & Bulk Curation

- **Views & Live Progress**: Switch between **Grid**, **Masonry**, and **Compact** views with **`SM` / `MD` / `LG`** scaling, page navigation or **Infinite Scroll**, and inline **Pending Ghost Cards** showing live generation progress until finished PNGs arrive.
- **Card Footer & Quick Actions**: Shows **Character Name** (click to filter), **LoRA Pills**, and **Image Details** (`width×height · aspect ratio · Base Model`), plus quick buttons to **Select**, **Rate (`1–5★`)**, **Favorite / Poster**, **Reuse Prompt**, open **Agent**, or **Reject** (with an **Undo** toast).
- **Search, Filters & Presets**:
  - Full-text search across prompts, tags, characters, visual tags, and LoRAs—including raw filenames, custom Couchy LoRA display names, and `@nicknames` (e.g. `@noir` or `lora:"Warm Film"`).
  - Multi-facet filters for **Characters** (`Match ALL` / `Match ANY` + *Include suggestions*), **LoRAs** (`Match ALL` / `Match ANY` + **Min / Max Strength**), **Favorites Only**, **Min Rating**, **Checkpoint** *(the Gallery label for a Krea 2 Base Model)*, **Collection**, **Tags**, **Date Range**, **Dependency Status** (`Exact Match`, `Available`, `Incomplete`, `Unknown`), **Civitai Share Status** (`Shared on Civitai`, `Draft Only`, `Published`, `Has Likes/Comments`, `New Activity` — propagated across collapsed **Series Stacks**), and **Rejected / Archived** modes.
  - **9 Sort Orders**, named **Saved Search Presets**, and **`ZIP (N)`** filtered export.
- **Bulk Toolbar**: Select cards or **`Shift + Click`** ranges to batch-apply **Ratings**, **Favorite**, **Archive**, **Reject**, **Tag**, **Character**, **Collection**, or **Selected ZIP** export.
- **Downloads & Export Metadata**: Single-photo downloads (from the Inspector) and filtered/selected **`ZIP`** exports stream your original file untouched by default. You can optionally enable **Insert Couchy Metadata on Export** (standard XMP photo metadata + `couchy` JSON) and/or **Insert Civitai Metadata on Export** (Civitai/A1111 `parameters` + resource hashes) under **System** to inject metadata in-memory on export without altering files on disk—see [Export Metadata Switches](./workflows-and-system.md#export-metadata-switches-downloads--zip).

## Series Stack Hierarchy

- **Series Stack**: Any group of related images kept together as a stack—whether generated at the same time, refined across turns, upscaled, or paired with a source **`Inspo`** upload.
- **Iterative Stack**: Working with the **Agent** to refine a single photo concept across multiple turns (plus any upscales or **Branch #N** offshoots). Continuing from the latest step overlays live `%` progress on that stack card and appends in place; branching from an earlier step splits into a new **Iterative Stack**.
- **Multi-Shot Set**: Giving the **Agent** (or **Quick Gen Box** / **Generation Studio**) one idea or prompt to generate multiple distinct shots (`x2`–`x8`) together. Grid cards disable whole-set **Agent** iteration; open the Inspector or **Series Mini Gallery (`S`)** and click **Iterate / Iterate #N** on a single shot to start a new **Iterative Stack** from it.
- Stacks started from an archived upload display **`Inspo`** as Step 1. Only one step per stack can be hearted at a time, serving as that **Series Stack**'s gallery **Poster Image**.

## Collections

- **Curated Photo Sets**: Group individual photos across your library into named collections (for example, portfolio picks, theme boards, or upcoming posts). A photo can belong to multiple collections, and memberships are content-hash tracked so they survive file moves and are included in annotation backups and optional XMP/Couchy metadata exports.
- **Create, Rename & Delete**: Open **Filters** in the Gallery and click **Manage** beside the **Collection** dropdown to create new collections, rename existing ones inline, click a collection to filter the Gallery by it, or delete a collection (deleting a collection only removes the grouping—your image files are untouched). You can also create a new collection on the fly from the **Image Inspector** or the **Gallery Bulk Toolbar**.
- **Add or Remove in the Inspector**: In the Image Inspector sidebar under **Collections**, pick an existing collection or choose **`+ New collection…`** to create and assign in one step. Click any assigned collection pill to filter the Gallery to that collection, or click **`×`** to remove the photo from it.
- **Bulk Add & Remove in the Gallery**: Filter the Gallery however you like, select photos (or **`Shift + Click`** ranges), and use the Bulk Toolbar's **Collection** dropdown to bulk-add to an existing collection or create a new one (`+ New collection…`). While viewing a filtered collection, the Bulk Toolbar also offers a **`Remove from <Collection>`** button to remove selected photos in one step.
- **Filtering & Active Collection Pill**: Pick any collection from the **Collection** filter dropdown (or **Manage** popover) to view its members, combinable with search, ratings, characters, LoRAs, and sort modes. While active, a dismissible **Collection** chip appears in the top Gallery filter bar so you can clear it in one click.
- **How Collections Interact with Series Stacks**: Collections store **individual photos**, not whole stacks. Selecting a collapsed **Series Stack** card in the Gallery and bulk-adding it to a collection adds only its visible **cover photo** (the favorited poster image, or the latest shot if none is favorited)—not the other shots in the stack. When filtering by a collection, curated photos display individually (uncollapsed) even if they originated inside a stack; open any photo in the Inspector to step through its stack strip and add additional individual shots.

## Image Inspector, Loupe & Navigation

- **Chronological Photo Walkthrough (`←` / `→`) & Stack Jump (`[` / `]`)**:
  - Pressing `←` / `→` (or using the on-screen viewer chevrons and mobile swipe) walks chronologically through every non-hidden photo inside each stack—including **`Inspo`** reference photos while skipping rejected or archived items per your active filter—before rolling seamlessly into the next or previous stack in the active gallery sort order.
  - Pressing `[` / `]` jumps directly to the previous or next collapsed stack top.
- **Full-Screen Viewer, Loupe & Quick Preset Capture**:
  - Toggle fullscreen (`Space`) or **Loupe (`L`)** (`2×`, `4×`, `1:1 Native`, click-to-pin).
  - Click the **Create Preset** bookmark button between **Favorite** and **Delete/Reject** in the Inspector header to save the active image's Base Model and up to 5 LoRAs (including character LoRAs and exact strengths) as a reusable preset auto-named `user0`, `user1`, etc. (reusing the lowest open number).
  - The right sidebar surfaces **Civitai Feedback** (when enabled and shared—see [Civitai Integration](./civitai-integration.md)), **Assigned Character**, **Workflow & Reproducibility** (`Run Workflow` and inline `4x` ESRGAN `Upscale`), **Series Stack** strip, copyable prompts, generation parameters, LoRA weights, visual tags, custom tags, collections, and notes.

## A/B Split Compare

- Click **Compare** in the Inspector bar for **Side-by-Side** or draggable **Overlay Wipe** comparison (`Fit` vs. `100% Native`).
- Includes a synchronized **Dual / Split `[A | B]` Loupe (`L`)**, a filterable **Compare with...** stack picker, per-slot step switching, **Swap**, and a collapsible **Diff Drawer** highlighting prompt, parameter, and LoRA differences with per-slot curation actions.
