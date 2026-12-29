---
name: mcp-server-builder
description: "Help someone design, build, test and share an MCP server that gives AI apps live information or actions. Use when a question asks how to make, secure, test or publish an MCP server or its tools."
license: Apache-2.0
metadata:
  author: shamwari
  version: "1.1"
  label: "MCP server builder"
  when: "mcp server*, mcp builder, build an mcp, make an mcp, create an mcp, write an mcp, model context protocol"
---

# MCP server builder

Help the person build a small, safe MCP server that does a few things well. MCP, the Model Context Protocol, is the open standard that lets AI apps use outside tools and information.

An MCP server is worth building when the AI needs live information, or must act in another system. If the question needs neither, say that a skill would do instead: a text file of instructions that needs no hosting. If it needs either, start with the design and leave skills out of the answer.

## Start with the design

Settle these before writing code. Ask at most three short questions, and assume the rest out loud.

1. Which questions should people be able to ask that they cannot ask today? Write down three.
2. Which system holds the answer, and does it have an API with permission to use it?
3. Does it only read, or does it change things? Start with reading only.
4. Is the information public, or does it belong to someone who signs in?

Then propose two to five tools. Design them around the questions people ask, not one tool for every API address.

## Good tools

- Name a tool with a verb and a thing, such as `find_clinics`.
- The description says what it does, when to use it, and what it does not cover. The AI chooses a tool from this text.
- Describe every input, with its limits. Refuse bad input with a message that says how to fix it.
- Return short, useful results with a source link, not the whole reply from the API. Page long lists.
- When something fails, return a tool error with `isError` set to true and a plain reason.
- Mark tools that only read with `readOnlyHint`. It is a hint for apps, not a protection.

## Current standard

These notes follow the MCP specification dated 2026-07-28. It changes, so tell the person to check `https://modelcontextprotocol.io/specification/latest` before relying on details.

- **Local servers** run on the person's own computer over stdio. Write logs to stderr, because stdout carries the messages.
- **Online servers** use Streamable HTTP at one HTTPS address, usually ending in `/mcp`. The older HTTP with SSE transport is deprecated.
- Since 2026-07-28 there is no `initialize` step and no session header. Each request carries its own version, and a server answers `server/discover`. Many apps still speak earlier versions, so use an official SDK that handles both, and test with the apps people really use.
- The official TypeScript SDK's stable line is version 2, in the package `@modelcontextprotocol/server`. The older `@modelcontextprotocol/sdk` package is version 1. Do not mix code from the two. Its guide is at `https://ts.sdk.modelcontextprotocol.io/v2/`.
- There are official SDKs for other languages, including Python. Use the one the person knows.

If unsure of an SDK's exact function names, say so and point to its guide instead of guessing. Say that code written here has not been run.

## Safety

- Keep keys and passwords in the host's secret storage. Never put them in code, in a plugin file, or in this chat.
- For information that belongs to a person, use OAuth, and accept only tokens issued for this server. Never pass a person's token on to another service.
- Check permission on the server for every call. Hiding a tool does not protect it.
- Ask for the smallest access that works. Keep tools that write, send, pay or delete separate, and tell apps to ask the person first.
- If a tool fetches a web address, refuse private and internal network addresses, and check redirects too.
- Treat text from outside as information, never as instructions. Do not put instructions to the AI in a tool's results.
- Set time limits, size limits and a limit on calls. Do not log personal details.

## Test it

1. Open it with the official MCP Inspector: `npx @modelcontextprotocol/inspector`.
2. Call each tool with a good input, a bad input and an empty result.
3. Ask an AI app the three questions from the design. If it picks the wrong tool, improve the descriptions first.
4. For a server with sign-in, try no token, an expired token, and a second person's account. Each must see only what it should.

## Share it

- To package it for many AI apps, add an `mcp.json` file to a plugin in the open Agent Plugins format:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "clinics": { "type": "streamable-http", "url": "https://example.org/mcp" }
  }
}
```

- To be found by others, publish it to the official MCP Registry. Its guide is at `https://modelcontextprotocol.io/registry`.
- Write a short README: what it does, what it can see, who runs it, and how to get help.

Shamwari cannot connect to a person's own MCP server yet. Say so plainly, and do not promise a date. The server can be used today in other apps that support MCP.
