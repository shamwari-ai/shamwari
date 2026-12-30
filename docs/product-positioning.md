# Shamwari product direction

Owner direction, 30 December 2026. Applies to the whole Shamwari ecosystem.
This supersedes law-first product positioning in earlier launch and
go-to-market records, without rewriting their historical implementation facts.

## Purpose and audience

Shamwari is a general-purpose AI companion and working platform for Africa and emerging markets, built in Zimbabwe.

Zimbabwe is the first country for product evaluation and local data coverage,
not the only country Shamwari serves or the limit of its ambition. We focus
on African communities and emerging markets: African languages and
code-switching, local knowledge, agriculture, informal trade and enterprise,
work, learning, collaboration and practical problem solving. Frontier models
are not assumed to have reliable coverage of those contexts.

## Research preview

Shamwari is a research preview across the ecosystem, not general availability.
Keep that status visible beside the main app brand and in marketing, public
docs and repository descriptions. Features and model availability may change;
users should verify important outputs. Published artifacts and tested code do
not establish end-to-end production availability.

## Product and platform

- Everyday conversation, research, writing and building; projects and
  persistent agent tasks, global artifacts with source links, and Factory
  sessions running OpenCode in an isolated Cloudflare workspace.
- Weather intelligence from Mukoko Weather's actual observations and
  forecasts; agricultural insights grounded in location, current weather
  and trustworthy agronomy sources. News, places, events and market data
  come from relevant platform services where available.
- First-party MCP services use private authorised Cloudflare service
  bindings where supported, rather than unnecessary public network hops.
  Weather MCP and native MCP Apps rendering are explicit integration and
  end-to-end verification requirements, not implied by a manifest.
- Law and public policy are valuable sources and an early proof of grounded
  retrieval, not the product's defining vertical.
- Organisational and family entities, not individual accounts, own their
  shared project resources; access follows entity membership and permissions.

## Knowledge and training

Build Ground, Mind and evaluation assets from licensed and traceable
sources representing Africa and emerging markets. Prioritise local
languages, regional dialects, mixed-language conversations, informal
economic practices, agriculturally relevant knowledge, local institutions
and everyday tasks. Start with Zimbabwe; add countries, languages and
datasets based on verified coverage and consent. Do not assume a Zimbabwean
law, currency, agricultural calendar or place applies in another country.

Treat current observations, forecasts, market prices and public news as
time-sensitive evidence, not permanent training facts. Record source,
region, applicable dates, rights and freshness; distinguish observation
from forecast and label missing evidence. Review quality with local
speakers and domain experts. Evaluate grounded answers, language fluency,
local relevance, practical utility, uncertainty, access and latency on
modest devices. Measure coverage and performance rather than claiming
superiority over frontier models without a benchmark.

The two rules in [AGENTS.md](../AGENTS.md) do not change. Personal-layer
content never reaches third-party inference. Training eligibility requires
open-weight provenance, explicit consent for conversations, and recorded
reuse rights; citation rights are not training rights.

## Release and documentation discipline

Keep this direction aligned across the repo description, README, site SEO
and landing pages, public docs, system prompts, plugin manifests, training
and evaluation READMEs, and organisation profile. Update docs in the same
PR as feature or architecture changes. Use the product monorepo as the
canonical source; keep migration history labelled as dated history.
Every product claim must distinguish planned, implemented, tested,
released and production-verified functionality.

Tracking: [positioning #267](https://github.com/shamwari-ai/shamwari/issues/267),
[Ground #87](https://github.com/shamwari-ai/shamwari/issues/87),
[live services #529](https://github.com/shamwari-ai/shamwari/issues/529),
[workspace #451](https://github.com/shamwari-ai/shamwari/issues/451) and
[Mind #20](https://github.com/shamwari-ai/shamwari/issues/20).
