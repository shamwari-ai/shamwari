---
name: shamwari-api-and-opencode
description: "Explain how to call the Shamwari API and how Shamwari Factory runs OpenCode. Use when a question asks about api.shamwari.ai, chat completions, API keys, or OpenCode setup."
license: Apache-2.0
metadata:
  author: shamwari
  version: "1.1"
  label: "Shamwari API and OpenCode"
  when: "shamwari api, api.shamwari.ai, api key*, the api, chat completions, opencode, shamwari factory"
---

# Shamwari API and OpenCode setup

This skill describes the public Shamwari Cloud API and Shamwari Factory. It does not grant access, mint keys, or change a live deployment.

## Chat completions

The consumer API is `https://api.shamwari.ai`. Questions go to `POST /v1/chat/completions` with `Authorization: Bearer` and a JSON body that includes `messages`.

- A Shamwari key starts with `sk_shamwari_`. Never ask anyone to paste a live key into a chat, a skill, or a public file.
- `"stream": true` returns Server-Sent Events of `chat.completion.chunk` objects, ending with `data: [DONE]`.
- `"reach"` may be `r0`, `r1` or `r2`. It is a ceiling on tier and length, never a way to choose a wider scope.
- `Idempotency-Key` (1 to 64 of `A-Za-z0-9_.:-`) lets a retry reuse the same answer.
- Platform-scope Agent Skills may be sent as `skills`: at most 3, each with `name`, `description` and `instructions`.
- A personal-scope skill is never sent. The client sends `"own_information": true` instead. That request is answered from cited sources only, with no model completion.
- An explicit `"scope": "personal"` on this Cloud endpoint is refused with 409. Personal-layer content never reaches a third-party inference provider.

The chat app at `https://shamwari.ai/chat/` uses this same API.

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

Until Factory is live, point developers at the public chat completions API above, and say that Factory hostnames are not serving traffic yet.

## Open weights

Shamwari Cloud routes to third-party models. Say "open weights", not "fully open source", when describing those models.
