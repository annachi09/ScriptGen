# ScriptGen - team setup

ScriptGen runs on **your own PC** (http://127.0.0.1:8420), with your own login, your own DB connection and your own
history. It updates itself from GitHub every time you start it.

## What you need
- Windows 10 / 11. No Python or admin rights needed - ScriptGen brings its own portable Python.
- Internet access to `github.com`, `api.github.com`, `codeload.github.com`, `python.org`, `pypi.org`,
  `files.pythonhosted.org` (first start; afterwards only GitHub for updates).
- Access to the OUC database through a tunnel: your own SSH / MobaXterm tunnel, or ScriptGen's built-in one
  (Settings → SSH tunnel).
- While the GitHub repo is **private**: the ScriptGen zip and a **setup file** (`.sgconn`) from RJ, plus its passphrase.
  The setup file holds the database connection and the read-only GitHub token for updates. You don't need a GitHub account.

## Install (once)
1. Get the ScriptGen zip from RJ (private repo), or, if the repo is public, open
   **https://github.com/annachi09/ScriptGen/releases**, take the **Latest** release and download **Source code (zip)**.
2. Extract it to a normal folder you own, e.g. `C:\ScriptGen` (not `Program Files`, not a synced OneDrive folder).
   Open the extracted folder - you should see `ScriptGen.bat`, `run_web.py`, `app`, `web`...
3. Double-click **`ScriptGen.bat`**.
   - Private repo: it asks for a GitHub token. Just press **Enter** - you import it with the setup file in step 4.
   - First start downloads Python + packages (1-2 minutes).
   - Your browser opens ScriptGen and **Notepad shows your first admin login** (`data\web_admin_first_run.txt`).
4. Log in, change the password (top right → Account), then **Settings → Share setup → Import into this copy**: choose
   the setup file, type the passphrase, **Check file**, keep "Import the GitHub token" ticked, **Import now**.
   No setup file? **Settings → Database**: server `localhost`, port `1433`, your DB user / password → **Test connection** → Save.
   Using the built-in tunnel? Fill **Settings → SSH tunnel** and Start it.

## Every day
- Start **`ScriptGen.bat`**. It checks GitHub; if a new version was released it downloads it first
  ("Updated to 1.x.y") and shows what's new. Your `data` folder (login, connection, passwords, history) is never
  touched by an update.
- Keep the black console window open while you work; close it (or Ctrl+C) to stop ScriptGen.
- While it runs, a **blue bar** tells you when a newer version is out: **Open Updates** (if you are allowed), or
  close the console window and start `ScriptGen.bat` again.

## Settings → Updates
Everyone sees the installed version, the latest release, what's new and the update log.
- **Update now** / **Roll back** - admins, plus the users an admin ticks under *Who can update*. Update now
  downloads the release, keeps a copy of the current version (last 3, in `data\update_backups`), swaps the code and
  restarts ScriptGen by itself - the page reloads after a few seconds. Roll back puts the previous version back the
  same way. `data` is never touched.
- **Auto-update** (admins): Off, every N hours, or nightly at a set time. It waits while a batch job is running.
- Works only when ScriptGen was started with `ScriptGen.bat` (not in RJ's git developer folder).

## Connection alerts
ScriptGen checks the connection every 90 seconds (every 20 seconds while it is down):
- **🔌 Not connected to the tunnel** - nothing is listening on `localhost:1433`: open your tunnel / VPN, or start it
  in Settings → SSH tunnel.
- **🛢 Database not reachable** - the tunnel is open but the DB login / query failed: check Settings → Connections.

A red bar stays at the top until it works again (then "✅ Connection is back"). Click **🔔 Desktop alerts** once to
also get Windows notifications when ScriptGen is in the background.

## Options / troubleshooting
| Situation | What to do |
|---|---|
| Updates: "token refused" / "repository is private" | Ask RJ for the new token or setup file: **Settings → Updates → GitHub access → Save token**, or import the file in Settings → Share setup. (`ScriptGen.bat -ResetToken` asks for it at start.) |
| Start without the update check | `ScriptGen.bat -NoUpdate` |
| "GitHub not reachable" | Starts the version you have; updates next time. Behind a proxy it uses the Windows proxy. |
| "package install failed" / first start fails | Check internet / proxy and start again; delete the `runtime` folder to redo the Python setup. |
| Windows SmartScreen / "file came from another computer" | Right-click the downloaded zip → Properties → **Unblock** before extracting. |
| Logs | `data\launcher.log` |

---

## For RJ - private repository (2026-12-28)
Do it in this order, so nobody loses updates:
1. Publish a version that has *Settings → Updates → GitHub access*, and let everyone update while the repo is still public.
2. Create **one** token: GitHub → your picture → **Settings → Developer settings → Personal access tokens → Fine-grained
   tokens → Generate new token**. *Repository access* = Only select repositories → `annachi09/ScriptGen`; *Permissions* →
   **Contents: Read-only**, nothing else; choose an expiration. Only you, the owner, can create it: GitHub does not offer
   your repository to a teammate's fine-grained token.
3. Save it in your copy (Settings → Updates → GitHub access).
4. Settings → **Share setup** → tick *Include the GitHub token* → send the file, and the passphrase separately.
5. When everyone has imported it, make the repo private on GitHub, then press **Test token**.

Everyone who has the token can read the whole repository. If someone leaves or it leaks: delete it on GitHub (their updates
stop at once), create a new one, share it again. Same when it expires. Never put the token in the code.

## For RJ - publishing a new version
Only a **GitHub Release** reaches the team; the twice-daily auto-commit keeps pushing to `main` without affecting them.

**In the app (2026-12-09):** Settings → Updates → **🚀 Publish a new version for the team** (admins, your developer
copy only). Pick the kind of release (first release / fix / new features / big change), check the notes (suggested from
the work logs since the last release) and press **Publish**. It does the same as the script below, with live steps;
the release itself is created with GitHub CLI, else with the GitHub login git already uses to push, else it gives
you the GitHub page to click **Publish release**.

Or from PowerShell:

```powershell
cd C:\MISC_RMA\ClaudeDev\ScriptGen\ScriptGen
powershell -ExecutionPolicy Bypass -File tools\make_release.ps1 -Version 1.1.0 -Notes "Reading Validation: Sanitary RITB/XML, guards"
```
It sets `VERSION`, commits, tags `v1.1.0`, pushes, and creates the Release (with GitHub CLI `gh`; otherwise it opens
the release page - click **Publish release**). First time: `-Version 1.0.0`.

Your own dev folder never auto-updates (it is a git working copy).
