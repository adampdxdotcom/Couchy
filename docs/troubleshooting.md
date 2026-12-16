# Troubleshooting

## Render Progress Percentages Not Showing (Jobs Stay on "Pending")

- **Symptom**: ComfyUI appears online, running/queued job counts update, `Pending` cards appear in the gallery, and completed renders still index normally—but live step percentages (`0%–100%`) never show while an image is generating.
- **Why it happens**: Couchy uses two separate channels to talk to ComfyUI:
  - **HTTP `/queue` polling** tracks online status, running/queued counts, and `Pending` cards (it does not provide step progress).
  - **WebSocket (`/ws?clientId=couchy-studio-client`)** is the only source of live step percentages.
  If ComfyUI and Couchy restart at the same time—or if ComfyUI restarts while Couchy is already running—the WebSocket can end up disconnected or stuck in a half-open state while HTTP polling keeps working normally. *(Note: ComfyUI also scopes progress events to the `client_id` that submitted the job, so renders started directly inside ComfyUI's own browser UI will show as `Pending` in Couchy without step percentages.)*
- **Solution**: Wait until ComfyUI is fully started and idle, then restart the Couchy container to establish a fresh WebSocket connection:

```bash
docker compose restart couchy
```

Run a new render from Couchy to confirm that live percentages have returned.

## Login, Password Reset & Reverse Proxy Issues

- **Forgot Admin Password**: Set `AUTH_ADMIN_USERNAME` (your admin username, or `admin`) and a temporary `AUTH_ADMIN_PASSWORD` (at least 8 characters) in `.env`, then restart Couchy (`docker compose up -d`). Once signed back in, remove `AUTH_ADMIN_PASSWORD` from `.env` and restart again so future password updates under **System &rarr; Account** persist across restarts.
- **"Too many failed login attempts" (`429`)**: Sign-in and initial setup are rate-limited to 15 failed attempts per 15 minutes per client IP. Wait for the window to reset or restart the Couchy container to clear the in-memory counter.
- **Sign-In Fails or "Cross-origin request blocked" (`403`) Behind a Reverse Proxy**: Couchy verifies that cookie-authenticated mutations come from the same host and marks session cookies `Secure` when served over HTTPS. Ensure your reverse proxy forwards `Host` / `X-Forwarded-Host` and `X-Forwarded-Proto: https` to the Couchy container.
- **Temporarily Disabling Login**: Setting `AUTH_ENABLED=false` in `.env` and restarting restores open local access immediately without deleting your account or any library data.
