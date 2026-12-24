# Routing Forms

Ask qualifying questions and automatically route visitors to the right event type, an external URL, or a message.

## Your forms and a team's forms

- **Your own forms**: click **Event types** in the sidebar, then **Routing forms** under it. The
  list shows your forms, with their responses over the last 30 days. Everyone has their own.
- **A team's forms**: open the team's page, tab **Routing forms** (see [Teams](./teams.md)). Only
  the team's managers and administrators see and change them. A team form opens under its team.

## Create a routing form

1. Click **New form** in the top bar: under **Event types > Routing forms** for a form of your own,
   or on a team page's **Routing forms** tab for a form of that team.
2. Enter a **Name** (e.g., "Inquiry form").
3. Add questions, rules and a fallback (see below).
4. Click **Create form** in the top bar.

The form is live at `/forms/{id}` while **Accepting responses** is ticked in the ⋮ menu of the form's top bar.

## Add questions

Questions are the fields visitors fill in.

1. Open the form, tab **Questions**.
2. Choose a type and click **Add question**: Text, Email, Phone, Number, Dropdown, Multiple choice (checkboxes), or Single choice (radio buttons).
3. Enter the question (shown to visitors).
4. Check its identifier (lowercase letters, digits and underscores). It's used in rules, prefill and URL parameters.
5. For choice types, enter the **Options (one per line)**.
6. Click **Optional** to make it **Required** if visitors must answer it (click again to undo).
7. Click **Save** in the top bar.

A question's ⋮ menu has **Move up**, **Move down** and **Remove question**. A form can have up to 50 questions.

## Add routing rules

Rules check the answers and send the visitor to an event type, an external URL, or a message.

1. Open the form, tab **Rules**.
2. Click **Add rule**.
3. Under **When**, choose **All of these match (AND)** or **Any of these matches (OR)**.
4. Add conditions: pick a **Question**, a **Condition** and a **Value**. Click **Add condition** for more. Example: "Company size is Enterprise AND Budget is greater than 50000".
5. Under **Then route to**, choose **An event type**, **An external URL** (https:// only) or **A custom message**.
6. Click **Save** in the top bar.

Rules are checked from top to bottom; the first one that matches decides where the visitor goes. Use **Move up** and **Move down** in a rule's ⋮ menu to reorder rules. If no rule matches, the **Fallback** is used.

### Conditions

- **is** / **is not** — Exact match.
- **contains** — The answer contains the text (text, email and phone questions).
- **is one of** — The answer matches one of several values (one per line).
- **is greater than** / **is less than** / **is between** — Number comparison (number questions).

### Set a fallback

Every form has a fallback: where visitors go when no rule matches. New forms show the message "Thanks! We will get back to you soon."

1. Open the form, tab **Rules**. The fallback is listed after the rules.
2. Under **Route to**, choose an event type, an external URL or a custom message.
3. Click **Save** in the top bar.

## Use a routing form

The form's **Share** tab shows its **Public link**, **Embed** code and **Headless routing URL**.

### Public link

Share the form link: `/forms/{id}`. Visitors fill it in, rules are evaluated, and they're routed to their destination.

### Embed in a website

Use the embed script (see [Embedding and integrations](./embedding-and-integrations.md)) to place the form on your website. Copy the snippet from **Embed** on the form's **Share** tab.

### Headless URL

Route visitors without showing the form. Answers are passed as URL parameters named after the question identifiers; the response is stored and the visitor is redirected straight to the target.

Example: `/forms/{id}/route?company_size=Enterprise&budget=60000`.

Two more parameters are optional: `timeZone` (an IANA time zone such as `America/New_York`) and `locale` (a language tag such as `de-DE`). They give the submitter's own time zone and language, which emails and texts sent to the submitter by a workflow use. Leave them out, or send one that isn't valid, and those messages use the form owner's, as they do for a form without them. A question whose identifier is `locale` keeps its parameter as its answer. The public form and the embed send both from the visitor's browser by themselves.

If the answers aren't valid, the visitor sees the form with the answers filled in. For a message target, the form page shows the message.

## Prefill the booking form

When a rule routes to an event type, answers are passed on to the booking page automatically: an answer is prefilled into the booking question with the same identifier. Questions with the identifiers `name` and `email` prefill the booker's name and email.

Example: if the routing form has a question with the identifier `company` and the event type has a booking question with the identifier `company`, the visitor's answer is already filled in when they reach the booking form.

The booking is linked to the form response.

## View responses

1. Open the form from **Event types > Routing forms** (or a team's **Routing forms** tab) and click its **Responses** tab.

You'll see a table with:
- The **Time** of each submission, in your time zone, language and 12- or 24-hour clock (**Settings > Preferences**). The CSV export keeps UTC.
- Each question's answer.
- **Matched** — the rule that matched (e.g., "Rule 2") or "Fallback", and how many rules were evaluated.
- **Target** — where the visitor was sent.

### CSV export

Click **Download CSV** in the ⋮ menu of the form's top bar to download all responses. The file has the submission time, one column per question identifier, the matched rule, the evaluation trace, the target (an event type by its name, or the link or message) and `target_id` (the event type's ID, empty for other targets).

## Manage routing forms

From the form's page:

- **Edit** — Change the name, description, questions, rules, or fallback, then click **Save** in the top bar.
- **Accepting responses** (⋮ menu) — Untick to turn the form off; its link and headless URL stop working. Tick it again to turn it back on.
- **Responses** tab — View submissions; **Download CSV** (⋮ menu) downloads them.
- **Delete form** (⋮ menu) — Deletes the form and all of its responses.

## Limitations

- Routing forms have no CAPTCHA.
- External URL targets must be https://.
- Each form response can lead to one booking.
