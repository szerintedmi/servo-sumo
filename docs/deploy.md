# Production

One container next to CallSitter on its OVH VPS, reached through its own Cloudflare Tunnel at `sumo.geekmango.com`. The setup follows CallSitter's (its `docs/deploy.md` explains the host, SSH and nightly maintenance), with everything separate where CallSitter's `bootstrap.sh` would overwrite it.

| | Where |
|---|---|
| App | `deploy/compose.yaml`, on `127.0.0.1:8790`; at most one core and 512 MB, and CallSitter goes first |
| Data | `/var/lib/servo-sumo/servo-sumo.db` (SQLite) |
| Settings and sign-in keys | `/etc/servo-sumo/sumo.env` (root only) |
| Tunnel | `servo-sumo-tunnel.service`, `/etc/cloudflared/servo-sumo.yml` |
| Deploy user | `sumo-deploy`, whose key can only run `/usr/local/bin/sumo-deploy` |

A push to `main` runs the checks and builds the image at the same time, and deploys that exact image once both have succeeded. `sumo-deploy` copies the database, replaces the container and waits until it is healthy; if it isn't, the previous release comes back. The site is away for a few seconds. Database changes are not undone by a rollback.

## Set up once

1. **GitHub**: create the repository and push `main`. The deploy job is skipped until step 5.
2. **Tunnel**, on the laptop. Pass the ID, not the name:
   ```sh
   cloudflared tunnel create servo-sumo
   cloudflared tunnel route dns <TUNNEL_ID> sumo.geekmango.com
   ```
3. **Sign-in**. Each is optional: a button only appears for a provider with keys.
   - Google: [console.cloud.google.com](https://console.cloud.google.com/auth/clients), a *Web application* client with redirect URI `https://sumo.geekmango.com/auth/google/callback`. Publish the consent screen, or only test users can sign in.
   - GitHub: [github.com/settings/developers](https://github.com/settings/developers), an *OAuth app* with callback URL `https://sumo.geekmango.com/auth/github/callback`.
4. **VPS**:
   ```sh
   ssh-keygen -t ed25519 -N '' -C github-actions@servo-sumo -f ~/.ssh/servo-sumo-deploy
   ssh callsitter-vps 'rm -rf servo-sumo-vps' && scp -r deploy/vps callsitter-vps:servo-sumo-vps
   scp ~/.cloudflared/<TUNNEL_ID>.json callsitter-vps:
   ssh callsitter-vps
   sudo install -m 0600 <TUNNEL_ID>.json /etc/cloudflared/ && rm <TUNNEL_ID>.json
   sudo ./servo-sumo-vps/bootstrap.sh          # creates the settings and stops
   sudo nano /etc/servo-sumo/deploy.conf       # DEPLOY_PUBKEY, TUNNEL_ID
   sudo nano /etc/servo-sumo/sumo.env          # sign-in keys
   sudo ./servo-sumo-vps/bootstrap.sh
   ```
5. **Deploys**: in Cloudflare Zero Trust, create a service token `github-deploy-sumo` and allow it (*Service Auth*) on the `ssh.callsitter.org` application. Then:
   ```sh
   gh secret set DEPLOY_SSH_KEY < ~/.ssh/servo-sumo-deploy
   gh secret set DEPLOY_KNOWN_HOSTS --body "ssh.callsitter.org $(ssh callsitter-vps cat /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f1,2)"
   gh secret set CF_ACCESS_CLIENT_ID
   gh secret set CF_ACCESS_CLIENT_SECRET
   gh variable set DEPLOY_SSH_HOST --body ssh.callsitter.org
   ```
   Run *Deploy* from the Actions tab.
6. **Cloudflare cache**: add a cache rule for `http.host eq "sumo.geekmango.com" and starts_with(http.request.uri.path, "/assets/")`, *Eligible for cache*. The 6 MB physics file isn't cached by default. Its name changes with its content, so nothing needs purging.

7. **Agents**: Claude calls `/mcp`, `/oauth/*` and `/.well-known/*` from Anthropic's servers, not from the player's browser. Bot protection or Cloudflare Access on those paths would break it.

## Run it

On the VPS: `sudo sumo-deploy status | rollback | backup`, and logs with `sudo docker compose --project-directory /opt/servo-sumo logs -f`. Changes to `deploy/vps` need the copy and `bootstrap.sh` from step 4 again.

The server runs fights in the background until all ratings are reliable. To stop that, for example if CallSitter needs the processor, set `BACKGROUND_FIGHTS=off` in `sumo.env` and recreate the container.

Backups in `/var/lib/servo-sumo/backups`: nightly (7 kept) and before each deploy (10 kept). OVH's daily backup of the whole disk includes them. To restore, stop the container, replace `servo-sumo.db` with a copy, delete `servo-sumo.db-wal` and `-shm`, make the file belong to user 1000, and start it.

## Try the image locally

```sh
docker build --platform linux/amd64 -t servo-sumo:local .
echo PUBLIC_URL=http://localhost:8790 > /tmp/sumo.env
SUMO_IMAGE=servo-sumo:local SUMO_ENV_FILE=/tmp/sumo.env SUMO_DATA_DIR=$PWD/data docker compose -f deploy/compose.yaml up
```
