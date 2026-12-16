# German translation: glossary and style guide

The terms and rules for MeetPad's German UI and emails. Every German string in `messages/de/*.json` follows this page. To add a string or a language, see [i18n.md](../i18n.md).

Last updated: 2026-12-06

Related: [i18n guide](../i18n.md) · [ADR-0018](../../adr/0018-ui-translations-next-intl.md) · [Product glossary](../../02-product/glossary.md)

---

## Register and voice

- **Sie, everywhere.** The booking page and the emails speak for the host to the host's clients and to strangers: consultants, practices, public bodies in Germany, Austria and Switzerland. "Sie" is the only register that cannot offend there. The dashboard uses it too, so a host who previews their own booking page sees no switch of register.
- **Never** use du, dir, dich, dein, euch or euer. `grep -niE '\b(du|dir|dich|dein\w*|euch|euer)\b' messages/de/*.json` must print nothing. The lower-case "ihr/ihre" cannot be grepped away, because "Ihr" is also the polite form: read each hit and confirm it is third person.
- **Gender:** generic masculine, without stars, colons or slashes: "Gastgeber", "Teilnehmer", "Administrator". The booker is addressed as "Sie" and is never named as a role in booker copy ("Ihr Termin", not "der Buchende").
- **Quotes:** „…“ (German low-high quotes), never "…".
- **Buttons and menu items** use the infinitive: "Speichern", "Termin buchen", "Link kopieren". Not "Speichern Sie".
- **Sentences** are full and polite, without exclamation marks. Errors say what to do: "Bitte geben Sie eine gültige E-Mail-Adresse ein."
- **"E-Mail"** with a hyphen and capital E, also in compounds: "E-Mail-Adresse", "Bestätigungs-E-Mail".
- **Dates, times, durations and numbers come from `Intl` only**, with the page's locale (for example "Montag, 7. Dezember 2026, 14:30"). Never write a date by hand, never append "Uhr" to a time, never put a date format pattern in a message.
- **No concatenation** of translated fragments. A count is an ICU plural, inline markup is `t.rich`.
- **Mind the length.** German runs about 30% longer. Prefer the shorter correct word so nothing is cut off at 390 px.
- **Anglicisms:** keep only the ones in the tables (Webhook, Workflow, Round Robin, API). Do not leave other English nouns in a German sentence.

## Glossary

English terms follow [the product glossary](../../02-product/glossary.md). The first block is the fixed core. The second block holds words that recur in today's UI.

### Core terms

| English | German | Notes |
|---|---|---|
| booking / book | Buchung (pl. Buchungen) / buchen | "Termin" for the meeting itself in booker copy ("Ihr Termin am ..."); "Termin buchen" |
| event type | Terminart (pl. Terminarten) | not "Ereignistyp", not "Event-Typ" |
| host / attendee / guest / organizer | Gastgeber / Teilnehmer / Gast (pl. Gäste) / Organisator | generic masculine |
| booker | (addressed as "Sie") | never a role noun in booker copy |
| invitee (email label) | Teilnehmer | |
| schedule / availability / working hours | Zeitplan / Verfügbarkeit / Arbeitszeiten | |
| date override / slot / time zone | Datumsausnahme / Zeitfenster / Zeitzone | |
| buffer / minimum notice / booking horizon | Puffer / Mindestvorlauf / Buchungszeitraum | |
| duration / location / notes | Dauer / Ort / Notizen | |
| seats / recurring | Plätze / wiederkehrend | |
| reschedule / cancel a booking | verschieben / absagen ("Abgesagt" as status) | |
| Cancel (dialog button) | Abbrechen | never "Absagen" |
| confirm / requires confirmation / accept / decline / pending | bestätigen / erfordert Bestätigung / annehmen / ablehnen / ausstehend | "Declined" as status: "Abgelehnt" |
| no-show / past / upcoming | nicht erschienen / vergangen / anstehend | |
| round robin / collective / managed event type | Round Robin / kollektiv / verwaltete Terminart | |
| team / member / owner / admin | Team / Mitglied / Inhaber / Administrator | |
| routing form / route (verb) | Routing-Formular / weiterleiten | |
| workflow / reminder / webhook / API key | Workflow / Erinnerung / Webhook / API-Schlüssel | |
| connected apps / embed | Verbundene Apps / Einbettung, einbetten | |
| calendar / conflict calendar / destination calendar | Kalender / Konfliktkalender / Zielkalender | |
| out of office / holiday / insights | Abwesenheit / Feiertag / Auswertungen | |
| private link / one-time link / hidden | privater Link / Einmal-Link / ausgeblendet | |
| active / inactive | aktiv / inaktiv | |
| Home / settings / profile | Übersicht / Einstellungen / Profil | Home is the signed-in start page |
| landing page | Startseite | what a visitor sees before signing in; never for Home |
| administration / instance | Verwaltung / Instanz | |
| username / time format / week start / language | Benutzername / Zeitformat / Wochenbeginn / Sprache | |
| sign in / sign up / sign out / magic link | Anmelden / Registrieren / Abmelden / Anmeldelink | |
| email / save / delete / edit / copy link | E-Mail / Speichern / Löschen / Bearbeiten / Link kopieren | |

### Terms mined from today's UI

Found by counting the nouns, verbs and `label=`, `placeholder=`, `title=` literals that recur three or more times in `app`, `features` and `components`.

| English | German | Notes |
|---|---|---|
| Close | Schließen | |
| Name | Name | |
| Password | Passwort | |
| Role | Rolle | |
| Time (column, label) | Uhrzeit | a time of day; "Zeit" only inside compounds |
| When | Wann | label of a date and time field |
| Days | Tage | |
| Week / Today | Woche / Heute | |
| Off / On | Aus / An | toggles and states |
| Copy / Copied | Kopieren / Kopiert | "Link kopieren" for "Copy link"; "Code kopieren" for "Copy code" |
| Disconnect / Connect | Trennen / Verbinden | "Kalender verbinden" for "Connect a calendar" |
| Preview page | Seite ansehen | |
| Move up / Move down | Nach oben / Nach unten | |
| Delete form / Delete account | Formular löschen / Konto löschen | "Konto" for the user account |
| Save changes / Unsaved changes | Änderungen speichern / Nicht gespeicherte Änderungen | |
| Not found | Nicht gefunden | |
| Webhooks / Teams / Calendars | Webhooks / Teams / Kalender | "Teams" is also the German plural |
| Theme / Appearance | Design / Darstellung | "Design" for the theme setting, "Darstellung" for the page that holds it |
| Light / Dark | Hell / Dunkel | theme names |
| Primary / Background / Surface / Highlight | Primärfarbe / Hintergrund / Fläche / Hervorhebung | colour settings |
| Sidebar | Seitenleiste | |
| Question | Frage | a booking question or routing form question |
| Needs confirmation | Erfordert Bestätigung | |
| Embed | Einbettung | noun, as a title; "einbetten" is the verb |
| Event types (page title) | Terminarten | |
| Integrations (Settings tab, Administration item) | Integrationen | |
| Language / Instance default | Sprache / Serverstandard | the instance's default language (Administration) |
| Sign-ups (admin tab) / Sign up | Registrierung / Registrieren | |
| Magic link / Reset link | Anmeldelink / Link zum Zurücksetzen | |
| Identity provider | Identitätsanbieter | OIDC |
| Neutral base / Corner radius | Neutrale Basis / Eckenradius | theme settings |
| Default colour mode | Standard-Farbmodus | |
| Quick filter / Info | Schnellfilter / Infos | |
| Fallback (routing form) | Auffangregel | the rule that applies when none matches; "Sonst" inside a rule row |
| Attribute (team member attribute) | Attribut | |
| Time (column heading) | Uhrzeit | never "Zeit" alone |

### Terms not in the tables

1. Check this page and [the product glossary](../../02-product/glossary.md) first.
2. Use a plain German word when one exists and is shorter than the English compound.
3. Keep a product or protocol name as it is ("Google Meet", "Microsoft Teams", "CalDAV", "Webhook"). List such keys, when German equals English, in `lib/i18n/identical-ok.json`.
4. Record the new term in the area's report under "New terms". The lock-in task adds it to this page.

## Do not translate

- REST API bodies and errors, OpenAPI text, webhook payloads, logs, metric names, environment variable names and CLI output.
- User content: event type and booking titles, descriptions, question labels, workflow and SMS bodies, team names, names of people.
- The default booking title ("<event> between <host> and <attendee>"). It is data, fixed when the booking is created. Hosts change it with an event name template.
- The product name and the instance's `appName`.
- The language names in the picker: "English", "Deutsch" (endonyms, the same in every language).

## Before and after

Ten pairs from today's UI. The English column is the current literal and stays exactly as it is. If the shipped string in `messages/de` ends up different, the shipped string wins and this table is updated.

| Where | English | German |
|---|---|---|
| Button | Save changes | Änderungen speichern |
| Dialog button | Cancel | Abbrechen |
| Button | Copy link | Link kopieren |
| Empty state | No apps are connected. | Es sind keine Apps verbunden. |
| Empty state | No deliveries yet. | Noch keine Zustellungen. |
| Error (server text) | Please fix the highlighted fields. | Bitte korrigieren Sie die markierten Felder. |
| Error (server text) | Sorry, that time was just taken. Please pick another one. | Dieser Zeitpunkt wurde soeben vergeben. Bitte wählen Sie einen anderen. |
| Email subject | Verify your email address | Bestätigen Sie Ihre E-Mail-Adresse |
| Email heading | This meeting was cancelled | Dieser Termin wurde abgesagt |
| Plural count | `{seats, plural, one {# seat left} other {# seats left}}` | `{seats, plural, one {# Platz frei} other {# Plätze frei}}` |

## Checks the glossary relies on

- `lib/i18n/messages.test.ts` fails when a German key is missing, has other ICU arguments than English, or equals the English text without being listed in `identical-ok.json`.
- `grep -n 'Event-Typ\|Ereignistyp' messages/de/*.json` prints nothing. "Ereignis" is right for a webhook event (`automation.json`), "Uhr" for the clock (`settings.json`) and "Absagen" for the verb in a sentence (`teams.json`); only a dialog button "Cancel" must not be "Absagen" (it is "Abbrechen").
- The Sie check above prints nothing.

## Known English left in German

Listed in `lib/i18n/server-text-ignore.json` with a `why` that starts "TRACKED GAP": booking update email bodies and some stored cancellation reasons (`features/bookings/server/notifications.ts`, `reassign.ts`, `features/teams/server/removal.ts`, `features/account/server/service.ts`) and the troubleshooter's schedule label. The callers sit outside the catalog's reach and need a locale passed in; the coverage test keeps them visible until then.
