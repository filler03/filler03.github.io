# Deployment

## Static Site (GitHub Pages)

The `public/` directory is deployed via **GitHub Pages**. Deployment is automatic on push — no build step.

- Push changes to the repo → site updates at `https://filler03.github.io/`
- All files are served as-is (HTML, CSS, JS, images)
- **No server-side processing** — PHP files in `sandbox/` will not execute

## Multiplayer Servers (VPS)

Both multiplayer apps run on a VPS as **systemd services** and are reverse-proxied through **nginx** so they appear under the site's domain without exposed port numbers.

### Ports

| App | Port | systemd Unit | URL Path |
|-----|------|--------------|----------|
| Basketball | 3100 | `basketball-mp.service` | `/multiplayer/basketball/` |
| Soccer | 3200 | `soccer-mp.service` | `/multiplayer/soccer/` |

### Service Units

The unit files are committed next to each app and installed into `/etc/systemd/system/`:

```text
apps/basketball/basketball-mp.service  →  /etc/systemd/system/basketball-mp.service
apps/soccer/soccer-mp.service          →  /etc/systemd/system/soccer-mp.service
```

They run as `www-data` (same as nginx), bind `127.0.0.1` only, set the port via
`Environment=PORT=…`, use `Restart=always`, and log to journald.

```bash
# Install / update after editing a unit file
sudo install -m 0644 apps/basketball/basketball-mp.service /etc/systemd/system/
sudo install -m 0644 apps/soccer/soccer-mp.service /etc/systemd/system/
sudo systemctl daemon-reload

# Enable at boot + start now (first time)
sudo systemctl enable --now basketball-mp soccer-mp

# Restart after code changes, and check status/logs
sudo systemctl restart basketball-mp soccer-mp
systemctl status basketball-mp soccer-mp
sudo journalctl -u basketball-mp -f
```

### Node Path (important)

The units call the nvm Node binary by absolute path:

```text
/root/.nvm/versions/node/v26.3.0/bin/node
```

If Node is upgraded or a different version is selected, update `ExecStart=` in both
unit files, reinstall them, and `sudo systemctl daemon-reload && sudo systemctl restart basketball-mp soccer-mp`.
A missing/moved Node binary is the most common cause of a service that exits immediately
(symptom: nginx returns **502 Bad Gateway**).

### Legacy: pm2

Earlier deployments used pm2 via each app's `ecosystem.config.js`. pm2 is **no longer
used or installed**; those files are kept only for reference. Use systemd.

### nginx Configuration

Each app needs a `location` block in the site's `server { ... }`:

```nginx
# Basketball
location /multiplayer/basketball/ {
    proxy_pass http://127.0.0.1:3100/;       # trailing slash strips prefix
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;   # required for WebSocket
    proxy_set_header Connection "upgrade";    # required for WebSocket
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 3600s;                 # don't cut idle game sockets
}

# Soccer
location /multiplayer/soccer/ {
    proxy_pass http://127.0.0.1:3200/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 3600s;
}
```

After editing nginx config:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### Critical Details

- **Trailing slashes matter.** Both the `location` path and `proxy_pass` URL must end in `/`. This strips the prefix so Node sees `/`, `/ws`, `/health`.
- **WebSocket headers required.** The `Upgrade`, `Connection`, and `proxy_http_version 1.1` lines enable WebSocket passthrough. Without them, the page loads but the game won't connect.
- **Same-origin benefit.** Because everything goes through the domain's HTTPS, the game automatically uses `wss://` — no mixed-content warnings.

### Health Checks

```bash
# Direct
curl -i http://127.0.0.1:3100/health
curl -i http://127.0.0.1:3200/health

# Via nginx
curl -i https://your-domain/multiplayer/basketball/health
curl -i https://your-domain/multiplayer/soccer/health
```

Both return `{"ok": true, ...}`.

### Changing Ports

Set the port in the app's systemd unit (`Environment=PORT=…`), reinstall the unit, then
match it in the nginx `proxy_pass` line. (`ecosystem.config.js` is legacy pm2 config and
is not read by systemd.)
