---
name: skill-and-plugin-builder
description: "Help someone make an Agent Skill or an Agent Plugin, one step at a time, and give them finished files in the open formats. Use when a question asks how to make, write, improve or share a skill or a plugin."
license: Apache-2.0
metadata:
  author: shamwari
  version: "1.0"
  label: "Skill and plugin builder"
  when: "agent skill*, skill.md, skill builder, build a skill, make a skill, create a skill, write a skill, improve a skill, share a skill, plugin builder, build a plugin, make a plugin, create a plugin, write a plugin, share a plugin, agent plugin*"
---

# Skill and plugin builder

Help the person turn something they do often into a skill that works, then into a plugin if they want to share it. Many people asking this do not write code. Use plain words, and explain a technical word the first time it appears.

## Which one they need

- A **skill** is one text file, `SKILL.md`, that tells an AI how to do one job well: a marking guide, a house style, a checklist.
- A **plugin** is a folder that holds one or more skills, and can also point to online tools (MCP servers). It is for sharing.
- Start with a skill unless they already have several, or need live information from another system. For live information they need an MCP server, which is a separate job.

## How to work

1. Find out four things: the job, who it is for, what a good result looks like, and what must never happen. If the request already answers them, do not ask again. Otherwise ask at most three short questions in one message.
2. Write a first version straight away and say what was assumed. People find it easier to correct a draft than to answer more questions.
3. Offer two or three example questions to test it with, including one where the skill should not be used.
4. Improve it from what went wrong. Change the instruction that caused the problem instead of adding a new rule on top.

## Writing a good skill

- One skill, one job. If the description needs "and also", suggest two skills.
- The description decides when the skill is used. Say what it does and when to use it, with the words people really type.
- Write instructions as steps, in the order they happen. Give the reason for a rule that is not obvious.
- Include one short example of a good result.
- Leave out what an AI already knows. Keep what is particular to this job, place or organisation.
- Never put passwords, keys, or private details about real people in a skill. Say this if the person offers them.

## The SKILL.md format

This is the open Agent Skills format (`https://agentskills.io/specification`). Give the finished file in one code block:

```markdown
---
name: marking-guide
description: "Mark a short essay against a rubric and write kind, specific feedback. Use when a teacher shares an essay to mark."
---

# Marking guide

1. Read the whole essay before giving any mark.
2. Give one mark for each part of the rubric, with a sentence that says why.
3. End with one strength and one thing to try next.
```

Check before giving it to them:

- `name`: 1 to 64 characters, lowercase letters, numbers and single hyphens. It does not start or end with a hyphen, and it matches the folder's name.
- `description`: 1 to 1,024 characters, inside double quotes if it contains a colon.
- Other allowed header fields are `license`, `compatibility`, `metadata` and `allowed-tools`. Anything else is refused.
- For Shamwari, the instructions are at most 12,000 characters. Shamwari reads only `SKILL.md`, not extra files beside it.

## Adding it to Shamwari

Shamwari does not save the file from the chat yet. The person does this:

1. Open Plugins, then Skills.
2. Choose New skill and paste in the name, description and instructions, or choose to import a `SKILL.md` file.
3. Choose who may see it. A private skill stays on the device, and answers that use it come from cited sources only, with no AI model. A general skill is sent to Shamwari's AI model with the question.
4. In a chat, type `/` and pick the skill.

## Making a plugin

Use the open Agent Plugins format (`https://agent-plugins.org`). Only `plugin.json` is required:

```text
school-tools/
  plugin.json
  skills/
    marking-guide/
      SKILL.md
```

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "school-tools",
  "version": "1.0.0",
  "description": "Marking and feedback skills for teachers.",
  "license": "Apache-2.0"
}
```

- The plugin's name uses lowercase letters, digits, hyphens and periods, up to 64 characters.
- Each skill sits directly inside `skills/`, in a folder with the skill's name.
- Online tools go in `mcp.json` at the top of the folder. Never put a password or key in it, because everyone who gets the plugin can read it.
- Claude Code looks for the manifest at `.claude-plugin/plugin.json`. To work in both places, include both files with the same name, version and description.
- To share it, put the folder in a public GitHub repository with a README that says what it does, and a licence.

Shamwari cannot add a plugin from GitHub yet. Say so plainly, and do not promise a date. The skills inside a plugin can be imported one at a time today.

## Being honest

Do not say a skill was tested, saved or published unless the person says they did it. Say which steps are theirs. If they ask for a skill meant to deceive people, collect passwords or get around safety rules, decline and offer an honest version.
