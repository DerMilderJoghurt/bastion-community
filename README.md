# Bastion Community

Skripte, Workflows, Jobs, Checks, Vorlagen und mehr für [Bastion RMM](https://github.com/DerMilderJoghurt/bastion-rmm), geteilt von allen, die es benutzen.

**Hier prüft niemand von Hand.** Jeder mit einem GitHub-Konto kann etwas teilen, und es ist sofort da. Sieh dir einen Eintrag ganz an, bevor du ihn übernimmst. Bastion zeigt dir dafür den ganzen Inhalt, schaltet Neues zuerst aus und lässt fremde Skripte erst nach deiner Freigabe laufen.

## Suchen und übernehmen

In Bastion links auf **Community**. Dafür brauchst du kein Konto. Gibt es später eine neue Fassung, zeigt Bastion sie an und vergleicht sie mit deiner. Von selbst übernimmt es nie etwas.

## Teilen

In Bastion auf **Community → Teilen**. Dafür verbindet dein Admin unter **Einstellungen → Community** ein GitHub-Konto. Bastion entfernt vorher Namen, Adressen und Zugangsdaten und zeigt dir, was hinausgeht.

- Jeder Eintrag ist hier ein Issue. Ein Workflow prüft ihn und legt ihn als Datei ab.
- Ändern und zurückziehen kann einen Eintrag nur das Konto, das ihn geteilt hat. Am besten aus Bastion heraus, dann bekommt er eine neue Fassung.
- Beim Zurückziehen leert der Workflow das Issue. Ganz löschen kann es nur, wem das Repository gehört.
- Kennwörter und Schlüssel lehnt der Workflow ab. Gefährliche Befehle bekommen einen Hinweis.

**Alles hier ist öffentlich.** Kundendaten, Namen, interne Adressen und Kennwörter gehören nicht hinein. Das gilt auch für Bilder und Kommentare.

## Wünsche und Fehler

In Bastion auf **Community → Wunsch oder Fehler melden**. Ein Daumen hoch an einem vorhandenen Eintrag hilft mehr als ein zweiter. Der Stand (offen, geplant, fertig) steht auch in Bastion. Der Betreiber bekommt bei jedem neuen Eintrag eine Nachricht.

## Einen Eintrag melden

In Bastion am Eintrag auf **Melden**. Schon bei der ersten Meldung bekommt der Betreiber Bescheid, sieht sich den Eintrag an und blendet ihn aus oder löscht ihn. Von selbst verschwindet nichts.

## Was der Betreiber darf

- Einträge, Wünsche und ganze Konten ausblenden und wieder einblenden, Einträge löschen.
- Name, Beschreibung, Hersteller, Tags und Kategorie eines Eintrags anpassen. Inhalt, Verfasser und Lizenz bleiben, und die Anpassung steht als Kommentar im Issue.
- Kategorien und Systeme umbenennen, zusammenlegen und löschen. Neue anlegen darf jeder beim Teilen: Der Name hat 2 bis 40 Zeichen, bei Systemen bis 30, je Konto gehen 20.

## Lizenz

Was du teilst, gibst du unter [CC0 1.0](LICENSE) frei: Jeder darf es benutzen, ändern und weitergeben. Teile nur, was du selbst gemacht hast oder veröffentlichen darfst.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `entries/<Konto-Id>/<Eintrag>.json` | die neueste Fassung |
| `versions/<Konto-Id>/<Eintrag>/<Nummer>.json` | alle Fassungen, höchstens die letzten 30 |
| `index.json`, `wishes.json` | Verzeichnisse, die Bastion liest |
| `notice.json` | Ankündigung für die Seite Community in Bastion |
| `check/` | die Prüfung und ihre Tests |
| `categories.json` | Alle Kategorien: die mitgelieferten und die beim Teilen angelegten |
| `systems.json` | Alle Systeme: die festen und die beim Teilen angelegten |
| `check/systems.json` | Die festen Systeme |
| `check/categories.json` | Die mitgelieferten Kategorien und die Wörter für den Vorschlag |

Die Einträge und Verzeichnisse schreibt nur der Workflow. Pull Requests mit Einträgen nehmen wir nicht an.
