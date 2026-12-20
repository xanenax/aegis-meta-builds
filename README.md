# Aegis Meta-Worker (0 € / Monat — genau wie Blitz & DPM.LOL)

Dieser Worker sammelt **vollautomatisch** über die offizielle **Riot Games `Match-V5` + `Timeline` API** echte Ranked-Solo/Duo-Matches (`EMERALD`, `DIAMOND`, `MASTER`), extrahiert:
- **Exakte chronologische Item-Kaufreihenfolge** (`ITEM_PURCHASED` → Start, Boots, Core 1 → 2 → 3, Situativ)
- **Komplette Runenseiten** (inkl. aller 9 Perk-/Shard-IDs)
- **Exakte Level 1–18 Skill-Reihenfolge** (`SKILL_LEVEL_UP`)
- **Most Popular vs. Highest Winrate** (mit Wilson-Score-Filter gegen 1-Spiel-Ausreißer)
- **Automatischen Patch-Reset** sobald ein neuer LoL-Patch erscheint

und veröffentlicht die fertige `meta-builds.json` kostenlos über **GitHub Pages** als CDN-Feed für **Aegis Overlay**.

## Einmalige Einrichtung (ca. 5 Minuten)

1. **Neues GitHub-Repository erstellen** (z. B. `aegis-meta-builds`, **Public** für kostenloses GitHub Pages) und den Inhalt dieses Ordners `meta-worker/` hineinpushen.
2. **Riot Production API Key beantragen** auf [developer.riotgames.com](https://developer.riotgames.com) (kostenlos):
   - *Produkt-Beschreibung (Copy-Paste):*
     > "Aegis Overlay is a free, Riot-compliant companion desktop app and transparent Borderless HUD using only official APIs (LCU, Live Client Data API, Match-V5, Data Dragon). No memory reading, no hooking, no enemy cooldown/ult timers, no automation, no in-game ads. Ranked Solo/Duo Champ Select names are anonymized. The production key runs a scheduled aggregator collecting high-elo Match-V5 + Timeline builds (most popular & highest winrate runes, items, and skill orders)."
3. **Secret setzen:** Im GitHub-Repo unter `Settings → Secrets and variables → Actions` ein Secret `RIOT_API_KEY` anlegen.
4. **GitHub Pages aktivieren:** `Settings → Pages → Source: GitHub Actions`.
5. **Feed einmal in Aegis eintragen:** Unter `Einstellungen → Meta-Feed URL`:
   `https://<dein-github-name>.github.io/aegis-meta-builds/meta-builds.json`
   → Danach aktualisiert sich Aegis **alle 4 Stunden vollautomatisch** im Hintergrund!

> **Tipp:** Mit einem Production Key kannst du `MAX_MATCHES_PER_RUN` im Workflow auf z. B. `400` und `RATE_LIMIT_PER_2MIN` passend zu deinem Key-Limit hochsetzen.

## Lokal testen
```powershell
node --test src/aggregator.test.mjs
```
