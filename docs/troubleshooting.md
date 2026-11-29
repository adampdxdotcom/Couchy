# Troubleshooting

## Render Progress Percentages Not Showing (Jobs Stay on "Pending")

- **Symptom**: ComfyUI appears online, running/queued job counts update, `Pending` cards appear in the gallery, and completed renders still index normally—but live step percentages (`0%–100%`) never show while an image is generating.
- **Why it happens**: Couchy uses two separate channels to talk to ComfyUI:
  - **HTTP `/queue` polling** tracks online status, running/queued counts, and `Pending` cards (it does not provide step progress).
  - **WebSocket (`/ws?clientId=couchy-studio-client`)** is the only source of live step percentages.
  If ComfyUI and Couchy restart at the same time—or if ComfyUI restarts while Couchy is already running—the WebSocket can end up disconnected or stuck in a half-open state while HTTP polling keeps working normally. *(Note: ComfyUI also scopes progress events to the `client_id` that submitted the job, so renders started directly inside ComfyUI's own browser UI will show as `Pending` in Couchy without step percentages.)*
- **Solution**: Wait until ComfyUI is fully started and idle, then restart the Couchy container to establish a fresh WebSocket connection:

```bash
docker compose restart comfyui-gallery
```

Run a new render from Couchy to confirm that live percentages have returned.
