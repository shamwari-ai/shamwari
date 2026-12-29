# Source review: what Shamwari may cite, and why

Tracking: #108, #17, #18, #87, #433. Read on **29 December 2026** unless a row says otherwise. The farming sources
have their own sheet, `docs/phase-1-agriculture-sources.md` (#148).

This sheet prepares decisions; it makes none. Nothing was loaded, no source was approved, no terms were accepted and
nobody was contacted. The last column is the owner's.

## Where things stand

- **The library is empty.** `knowledge.passages` and the older `shamwari.knowledgeBase` both hold 0 documents. Their
  search indexes are ready.
- So today an answer can cite only **our own seven sites**: Zimbabwe Travel Information, Nyuchi Docs, Shamwari Docs,
  Mzizi, SiafuDB, Open NTL and Bundu Docs.
- Loading goes through `POST /v1/shamwari/ground/ingest`, which needs a signed-in person who may manage data. It
  refuses a source that is not approved.

## Two texts that must not be loaded as they are

1. **The 2013 Constitution.** Amendment No. 3 was signed on 7 July 2026. Parliament now elects the President, and terms
   went from five years to seven. Amendments No. 1 (2017) and No. 2 (2021) also apply. The 2013 text alone would give a
   wrong answer with a real citation under it, which is worse than no answer.
2. **ZIMRA's Acts "updated to 1 December 2024".** The Finance (No. 7) Act of 2025 raised VAT from 15% to 15.5% from
   1 January 2026 (ZIMRA Public Notice 07 of 2026). Those files also carry a private editor's notes, which are not law
   and are not free to reuse.

## Zimbabwean law itself is not copyright

Copyright and Neighbouring Rights Act [Chapter 26:05], section 10(6), read in
[ARIPO's copy](https://aripo.org/storage/resources-member-state-laws/1730129699_zw020en-compressed.pdf):

> The following public documents shall not be eligible for copyright: (a) official texts of enactments; (b) official
> texts of Bills prepared for presentation in Parliament; (c) official records of judicial proceedings and decisions;
> (d) notices, advertisements and other material published in the Gazette; … (f) treaties; (g) public registers; …

A proviso keeps any restriction another law makes. This covers the words of the law. It does not cover a publisher's
headnotes, commentary or layout, and it does not override the terms of the website the copy came from. It is our
reading, not legal advice.

## The sources

| Source                                                                             | Terms, as published                                                                                                                                                                                                                                                      | Proposed                                                                                                              | Owner's decision |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Acts, Statutory Instruments, Gazette, judgments** (the official text)            | Section 10(6) above                                                                                                                                                                                                                                                      | Cite and quote, from a current official copy                                                                          |                  |
| **ZimLII**                                                                         | [Terms](https://zimlii.org/terms-of-use/) (notice of 8 October 2025): CC BY-NC 4.0 by default; "Scraping and bulk downloading from this website is strictly prohibited"; "Please email us if you would like to access our data in bulk". `robots.txt` blocks AI crawlers | **Do not fetch.** Ask Laws.Africa for bulk or API access; link to it meanwhile                                        |                  |
| **ZIMRA** (approved, typed `tariff`)                                               | [Acts](https://www.zimra.co.zw/legislation/17-acts). No reuse terms found; `robots.txt` allows it                                                                                                                                                                        | Law text yes, once current and with the editor's notes removed. Confirm the approval covers Acts, not only the tariff |                  |
| **Parliament** (Constitution, Hansard, Bills; approved)                            | Not read: the site blocks scripts and that was respected                                                                                                                                                                                                                 | A person downloads the current Constitution in a browser                                                              |                  |
| **Veritas**                                                                        | Not read again; partnership first                                                                                                                                                                                                                                        | Hold                                                                                                                  |                  |
| **MoHCC, EDLIZ**                                                                   | Not read                                                                                                                                                                                                                                                                 | Hold: needs a clinician to review it, whatever the licence                                                            |                  |
| **ZIMSEC**                                                                         | Licence agreement needed                                                                                                                                                                                                                                                 | **Never** without one                                                                                                 |                  |
| **RBZ, Ministry of Finance, PRAZ, ZIMSTAT** (approved)                             | Not re-read. ZIMSTAT's notice is a bare copyright claim (read 1 November 2026)                                                                                                                                                                                           | Facts and figures with the date shown, linking to the page. Re-confirm ZIMSTAT                                        |                  |
| **Voice of America, Shona and Ndebele** (approved)                                 | [Terms](https://www.voanews.com/p/5338.html): "All text, audio and video material produced exclusively by the Voice of America is in the public domain", with credit. AFP, AP and Reuters stories on the site are not, and may not be stored                             | VOA's own stories only; leave out every agency story                                                                  |                  |
| **Wikipedia, Shona and Ndebele** (approved)                                        | [Terms](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use): text is CC BY-SA, reusable with credit and the same licence                                                                                                                                          | Yes, with the link. Not an authority on law, tax or health                                                            |                  |
| **Farming data under CC BY** (WFP food prices, WFP rainfall, FEWS NET through HDX) | Licence recorded with each dataset in the `agriculture` database                                                                                                                                                                                                         | Yes, with credit and date. These are numbers, so they need an API route, not the library                              |                  |
| **FAO**                                                                            | CC BY 4.0, plus "Datasets shall not be used for or in conjunction with the promotion of a commercial enterprise" (read 1 November 2026)                                                                                                                                  | Hold until someone legal has read that clause                                                                         |                  |

A source marked yes here may be cited. It may **not** train Mind: that is a separate decision (Rule 2 in `CLAUDE.md`).

## Do the answers match their sources?

`gateway/eval` asks 20 real questions through the gateway's own source search and the model people get, then checks
every link, section and figure against the passages the model was given. `npm run eval:live` runs it by hand; the
checker's own tests run in CI. Results are never training data.

Measured on 29 December 2026, from outside Cloudflare's network:

|                                            | Old instructions                         | New instructions                                 |
| ------------------------------------------ | ---------------------------------------- | ------------------------------------------------ |
| VAT rate                                   | "15%", wrong, 3 of 3                     | Does not guess, names ZIMRA                      |
| Who elects the President, and for how long | The pre-2026 rule, wrong, 3 of 3         | Says it was amended in 2026 and to check, 3 of 3 |
| Monthly income where PAYE starts           | Figures from memory, different each time | Does not guess, names ZIMRA                      |
| Our own pages: answers with no problem     | 9 of 14                                  | 11 of 14                                         |

The last row is a small sample and moves by one or two between runs. The first three are the result to rely on.

Still open:

- **The right page came too late for 4 of 14 questions.** Each site gets 1.2 seconds. Zimbabwe Travel Information is
  the slowest, so a visa question can lose the fee that is on our own page. The gateway now logs `own site too slow`,
  so the limit can be set from what happens in production instead of from here.
- Section numbers from memory are still given (section 56 for equality, which was right in the 2013 text).
- The check does not catch a wrong sentence that has no figure, link or section in it. A person still has to read those.
- The Shona and Ndebele questions need a native speaker's check (#113), and the set needs a practitioner's questions.
