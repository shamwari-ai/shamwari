# Plugins and adapted skills

Shamwari is a research preview. A plugin is a package of instructions
(Agent Skills) and, in some cases, online tools (MCP servers). Installing
a skill is not the same as connecting an account or granting tool access.

## Where packages come from

- **First-party:** Shamwari and ecosystem skills and services, such as
  Mzizi, Mukoko Weather, News, Kweli and Events, documentation, GitHub
  guidance and Engineering.
- **Adapted:** source-reviewed copies of free third-party plugins,
  maintained by Shamwari under their recorded licences. HR, Operations,
  Marketing and Small Business are adaptations of Anthropic's plugins.
  They retain attribution and replace or omit dependencies on the
  original provider's services. See each package's README and licence
  for its source and changes.
- **External:** public GitHub plugins may be inspected. A package on the
  [checked marketplace](https://github.com/shamwari-ai/marketplace)
  is pinned to a reviewed commit; checked does not mean trusted or
  free of faults. The [plugin reader](https://github.com/shamwari-ai/plugins)
  validates the package and records the pinned version.

## What a package can do

Skills supply text guidance for the selected task. Skills-only packages
do not connect accounts, execute scripts, grant permissions or call the
original publisher's services by themselves. The research-preview reader
recognises Agent Skills and Agent Plugins, Claude Code, ZCode and OpenCode
formats. Reading a manifest does not enable its executable hooks, commands,
agents or arbitrary MCP endpoints.

First-party MCP integrations, native MCP Apps and Factory execution are
separately managed capabilities. Check the individual integration's status
and authorisation before relying on it. GitHub linking is scoped to the
person's authorised repositories; the staff review MCP is not a public
plugin. An adapted plugin cannot grant itself additional project, entity,
repository or provider access.

Use the Plugins page to inspect the source and what a package can see.
Review a skill before using it, grant only the permissions you need,
and do not paste secrets or unrelated personal data into a prompt.

## Contributions and updates

See the [marketplace review policy](https://github.com/shamwari-ai/marketplace/blob/main/REVIEW.md)
for the review process. Updates require a new reviewed version; a source
repository changing alone does not update a pinned package. Always check
the [release history](https://github.com/shamwari-ai/shamwari/releases)
and [product status](https://www.shamwari.ai/project/) separately from the
catalogue.
