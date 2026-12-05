# Demo — Präsentations-Choreografie

Start: `npm run demo` (wiped and reseeds `data/demo/`, listens on
http://127.0.0.1:8420, opens the browser). Everything is offline and
deterministic — only the LLM is scripted; ingest, rule machine, persistence
and UI are the real pipeline. `CCH_DEMO_AUTOANSWER_MS` (default 15 000) sets
the fallback delay for scripted `ask_user` replies; answering in the UI always
wins.

## Zugänge (Passwort = Benutzername)

| Benutzer      | Rolle      |
| ------------- | ---------- |
| `admin`       | admin      |
| `lea`         | teamleader |
| `anna`, `ben` | clerk      |

Die Demo-Zugänge stehen auch als Klick-Hinweis auf der Login-Seite.

## Ablauf (~10 Minuten)

1. **Als `lea` anmelden** (Teamleitung sieht Zuweisungen). Vorgangsliste kurz
   überfliegen: sechs frische Szenarien (Status „aufbereitet“), drei
   abgeschlossene Vorgänge, Verlaufsvorgang ganz unten.
2. **„Rechnung RE-2026-041“** öffnen → „Agent starten“. Beim Streamen
   narratieren: Werkzeugaufrufe (`search_text`, `read_document`) erscheinen
   live; danach die Zusammenfassung und Status „wartet auf Freigabe“. IFF-Karte
   zeigen (Debitor, H05 1.200,00 EUR, Beleg) → **Freigeben**.
3. **„Eingescannte Anfrage“** → „Agent starten“. Der Agent stellt eine
   Rückfrage (Scan ohne Textebene, OCR nicht verfügbar). Live im Chat
   antworten — oder den Auto-Antwort-Fallback zeigen. Danach Freigabe-Karte:
   die Angaben stammen aus der Antwort, nicht aus dem Dokument.
4. **„Zahlungseingang RE-2026-100“**: erste Einreichung verstößt gegen die
   Regelprüfung (Zahlung > Forderung) → REJECTED im Chat sichtbar → korrigierte
   Einreichung wird akzeptiert. Einreichungshistorie (2 Einträge) zeigen.
5. **„Mahnung Gesamtschuldner“**: SG-Debitor
   „SGMüllerMüller-Brandenburger“ + beide echte Personen als Subdebitoren;
   erster Versuch mit überlangen Namen wird abgelehnt.
6. **„Bestandsfall AZ 202618774“**: Zahlung auf bestehendes Aktenzeichen —
   kein Debitor-Objekt.
7. **„Sammelliste Forderungen März“**: drei Fälle aus einem XLSX-Vorgang.
8. **Verwaltung** (als `lea` sichtbar): Monitoring — Token/Kosten-Verlauf und
   der abgeschlossene A/B-Vergleich (`exp-prompt-v2`: „tight-budget“ schlägt
   „control“), Werkzeug-Statistik, Regelverstöße.
9. **Export ZIP** (Arbeitsliste): enthält die freigegebenen Vorgänge;
   ZIP öffnen und `manifest.json` + Fall-XML zeigen.
10. Optional: Vorgang löschen (Bestätigungsdialog) und Zuweisung per
    Teamleitung ändern.

## Reset & Stabilität

- Jeder Neustart von `npm run demo` setzt alles zurück.
- `packages/server/test/demo.test.ts` führt alle sechs Szenarien
  end-to-end aus — wenn die Tests grün sind, funktioniert die Präsentation.
