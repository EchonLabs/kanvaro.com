# MCP server documentation

**Start here:** [MCP server README](../README.md) (what it is, tools, commands).

## Guides

| To | Read |
|---|---|
| Run everything in Docker behind HTTPS, as it will be deployed | [Deployment rehearsal](../deploy/README.md) |
| Connect Claude, ChatGPT, Gemini or Antigravity, and see what works | [Testing from AI clients](guides/ai-clients.md) |
| Run it locally with `npm run dev` and Kanvaro's real sign-in | [Live test guide](guides/live-signin-test.md) |
| Create the test users and data | [0.7 Test instance](phase-0/0.7-test-instance.md) |
| Operate it in production | [8.6 Runbook](phase-8/8.6-runbook.md) |

## Design and decisions

| Document | Holds |
|---|---|
| [0.4 Decision record](phase-0/0.4-decision-record.md) | Decisions D1–D11 and open questions Q1–Q8 |
| [D10 Token exchange](decisions/D10-token-exchange.md) | How sign-in works between Kanvaro and this server |
| [Kanvaro OAuth contract](kanvaro-oauth-contract.md) | What this server expects from Kanvaro's sign-in |
| [0.6 Tool catalogue](phase-0/0.6-tool-catalogue.md) | All 60 tools, response filters, and Kanvaro findings F11–F35 with their status |

## Release reports (phase 8)

| Report | |
|---|---|
| [8.1 Role matrix](phase-8/8.1-role-matrix.md) | What each role can do with each tool |
| [8.2 Security tests](phase-8/8.2-security-tests.md) | |
| [8.3 Failure tests](phase-8/8.3-failure-tests.md) | |
| [8.4 Secret scan](phase-8/8.4-secret-scan.md) | |
| [8.7 Demo](phase-8/8.7-demo.md) | |

8.5 (deployment to the VPS) is not done yet.

## Background (phase 0 research, kept as written)

[0.1 Authorization spec](phase-0/0.1-authorization-spec-notes.md) ·
[0.2 SDK decision](phase-0/0.2-sdk-decision.md) ·
[0.3 Claude Code sign-in test](phase-0/0.3-claude-code-redirect-test.md) ·
[0.5 Route check](phase-0/0.5-route-check.md)
