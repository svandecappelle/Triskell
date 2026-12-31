---
title: "Markdown preview"
description: "See a formatted Markdown file next to its text, as you type."
---

# Markdown preview

**Ctrl+Shift+M**, the button at the end of the tab bar or **View > Markdown preview** shows the formatted file on the other side of the editor. The same shortcut closes it; from the preview, it goes back to the text.

- The preview follows your typing, even without saving, as well as the editor's theme and text size. It comes back with the session.
- Headings, lists, checkboxes, tables, quotes, colored code, links, images and simple HTML, as on GitHub. Footnotes, `[!NOTE]` callouts, formulas and Mermaid diagrams stay as text.
- **Images**: those of the project are displayed (10 MB at most), including in a folder opened over SSH. Images from the web are not downloaded: a placeholder takes their place, and a click opens them in the browser.
- **Links**: the web opens in the browser, another Markdown file in the preview, everything else in the editor. A link that leads outside the project is not followed.
- Nothing the file contains is run: scripts, styles, forms and frames are removed.
