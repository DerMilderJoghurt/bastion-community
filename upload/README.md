# Bastion Community Upload

Programm für Windows und Mac, das Skripte in die Community von Bastion RMM hochlädt: aus einem GitHub-Repo, von einem Link oder aus Dateien.

1. Programm starten. Es öffnet ein eigenes Fenster.
2. Oben rechts **Mit GitHub anmelden** und den Code auf GitHub eingeben.
3. Link einfügen oder Dateien hineinziehen, bei einem Repo die Skripte auswählen.
4. Unter **Bearbeiten** Name, Autor, Version und alles andere festlegen, auch für mehrere auf einmal.
5. **Hochladen**.

Dieselbe Quelle noch einmal hochgeladen ergibt eine neue Fassung desselben Eintrags. Unter **Meine Einträge** ziehst du etwas zurück. Gehört dir das Community-Repo, wird dabei auch das Issue gelöscht, sonst geschlossen und geleert.

**Die Programme sind nicht signiert.** Windows: „Weitere Informationen“, dann „Trotzdem ausführen“. Mac: einmal öffnen, danach unter Systemeinstellungen → Datenschutz & Sicherheit auf „Dennoch öffnen“.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `main.go`, `github.go` | Dienst nur für diesen PC, Anmeldung, Zugriff auf GitHub. Schreiben kann er nur Issues und ihre Kommentare, löschen nur eigene. |
| `web/` | Oberfläche. `core.mjs` liest Skripte wie Bastion und baut die Einträge. |
| `system_*.go`, `show_*.go` | Anmeldung verschlüsselt ablegen (Windows: DPAPI, Mac: Schlüsselbund) und Fenster öffnen (Windows: Edge, Mac: eigene App mit WebKit über [purego](https://github.com/ebitengine/purego)) |
| `test/` | Tests. `window.mjs` klickt das Programm gegen ein nachgebautes GitHub durch, `mac.mjs` das Fenster am Mac. |

Bauen: `./build.sh`, danach liegen beide Programme in `dist/`.
