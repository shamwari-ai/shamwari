---
name: shamwari-api-and-opencode
description: "Point developers to the Nyuchi API and explain how Shamwari Factory runs OpenCode. Use when a question asks about api.shamwari.ai, chat completions, API keys, or OpenCode setup."
license: Apache-2.0
metadata:
  author: shamwari
  version: "1.2"
  label: "Developers and OpenCode"
  when: "shamwari api, api.shamwari.ai, api key*, the api, chat completions, opencode, shamwari factory"
---

# Developers and OpenCode

This skill says which API developers use, and what Shamwari Factory is. It does not grant access, mint keys, or change a live deployment.

## Which API developers use

Shamwari has no developer API of its own. Developers build with the Nyuchi API, which has places, events, news and weather under one key.

- Documentation: `https://docs.nyuchi.com/api/overview/`. Keys: `https://docs.nyuchi.com/api/api-keys/`.
- Shamwari's answers are not part of the Nyuchi API yet. Say so plainly, and do not promise a date.
- `https://api.shamwari.ai` serves Shamwari's own web and phone apps, for people who are signed in. No developer keys are issued for it.
- Never ask anyone to paste a live key into a chat, a skill, or a public file.

## Ground and citations

Answers about Zimbabwean law, tax and policy are grounded in retrieved sources. A client should show the citations the response carries: title, heading, authority, effective date and link.

## OpenCode and Shamwari Factory

Shamwari Factory is OpenCode with its web UI, one workspace per signed-in person, planned at `factory.shamwari.ai`. It is built and tested, and it is not live.

When it is live:

- Sign-in is Shamwari sign-in. Each person gets a separate workspace.
- OpenCode is configured with one provider, `shamwari`. Model calls go to the Shamwari gateway, not to another vendor.
- The container may reach `api.shamwari.ai` and `github.com`. Other hosts are refused.
- No Shamwari account data, chat history or personal skills are placed in the container. The workspace is for code repositories the person clones into it.
- Factory traffic is marked so it is never used as Mind training data.

Until Factory is live, say that Factory hostnames are not serving traffic yet.

## Open weights

Shamwari Cloud routes to third-party models. Say "open weights", not "fully open source", when describing those models.
