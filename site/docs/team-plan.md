# Team memory

A MemIndex server lets a team save and read memory in shared projects. Access depends on both the person's role and the key they use.

This page explains access on a configured server. Ask your server operator for the first owner key and project setup. This page explains permissions; it is not a complete team onboarding guide.

## Roles

| Role | What it can do with suitable key permissions |
| --- | --- |
| Read-only | Read, search, export memory, and read usage. |
| Member | Also save memory and delete individual notes. |
| Admin | Also clear a project's memory and manage members and keys. |
| Owner | Has the admin permissions and can manage ownership. |

A key can allow less than its holder's role. A read-only key stays read-only even when its holder is an owner. Keys can also be limited to a project.

Managing the team's members and listing or revoking keys requires a team-wide key. An admin cannot grant a higher role than their own. The server keeps at least one owner.

## Invite someone

The server has an invitation API. This is not yet a documented team signup screen.

An owner or admin creates an invitation with an email address and role. Invitations expire after seven days by default. The operator can choose from one to thirty days.

The server returns a one-use invitation token. The administrator must share it privately; creating it does not send an invitation email. Accepting it joins the team and returns the person's first key and connection details. The key is shown at that point, so save it securely.

For an operator using the API:

| Action | Request |
| --- | --- |
| List members | `GET /v1/members` |
| Create an invitation | `POST /v1/members/invites` |
| Accept an invitation | `POST /v1/invites/accept` |
| Change a role | `PATCH /v1/members/:userId` |
| Remove a member | `DELETE /v1/members/:userId` |
| List keys | `GET /v1/keys` |
| Revoke a key | `DELETE /v1/keys/:id` |

Creating an invitation takes an `email` and a `role`. The API calls the read-only role `viewer`. Accepting takes the invitation `token`. Team-management requests need an authorized key; accepting an invitation uses the token itself.

## Connect the team's tools

Give each machine its own key. Give search-only clients read permission. Use a project-limited key where a client needs only one project.

Connecting an MCP client gives it search tools. Saving its conversations needs a supported capture integration. See the [agent pages](index.md#agent-integrations).

## Change or remove access

Role changes apply on the next request. Removing a member revokes their keys. Revoking one machine's key leaves other valid keys usable.

Anyone allowed to read memory can export the memory their key can access. Choose roles and project limits with that in mind.

## Pricing and availability

You can run the server yourself without a MemIndex hosting subscription. You provide the machine, model access, and backups.

The published hosting plans are Lite, Pro, and Max. The pricing page does not define a separate team price or seat allowance. Ask [hello@memindex.ai](mailto:hello@memindex.ai) about a hosted team arrangement. See [hosting and plans](hosting-and-plans.md) for plan details and a link to pricing.
