# Omnichannel integrations

## 2026-11-24: connection transport and commercial channel identity

Zernio is an internal connection transport. New supported platforms are
stored as `zernio_<platform>` in conversation and connector rows, while
the UI, reports and deal attribution show the base commercial channel
(`Gmail`, `X`, `Threads`, etc.).

CRM-only integrations (`hubspot`, `salesforce`) are connectors, never
`ChannelType` values. Conversation providers and CRM providers must stay
separate: inventing a HubSpot or Salesforce conversation would bypass the
normal inbox model and duplicate memory.

Google Business uses `review.new` as an inbox event. Its `social_comment_id`
is the Google review id and outbound replies call
`/inbox/reviews/{reviewId}/reply`, not the generic conversation endpoint.
Threads comments, X replies and TikTok comments use the generic
`/inbox/comments` endpoint. The common outbound send helper must preserve
that distinction.

Telegram connection is code-based, not OAuth: the short-lived code is
stored only in the connection attempt metadata, polled after the user
adds the bot to a group/channel, and the connector is created only after
Zernio confirms completion.

## 2026-11-24: channel add-ons and after-hours AI

Channel availability is not a plan default. The platform operator enables
each `channel_*` override per account; migration 209 only backfills existing
WhatsApp/native Meta/Zernio connections so current tenants are not interrupted.
Client UI keeps the whole catalog visible, while connection, send, inbound
webhook and background-send paths must all enforce the matching entitlement.

Business hours block new flows and deterministic automations, but an enabled
AI auto-reply may still answer outside hours, including after image/PDF
analysis completes in the background. The closure notice is sent only when
neither an active flow nor the AI handled the inbound message.

Image/PDF validation uses OpenAI first for task pricing and reroutes provider
failures to Anthropic's vision/document blocks when the account has both chat
credentials. The retry preserves billable usage under the provider that
actually completed the request.

PostgreSQL checks for template names must separate `char_length(... ) <= 512`
from the character-class regex. A bound like `{1,512}` in the regex raises
`2201B invalid repetition count` and makes every settings insert fail.

Critical-case classification must not trust the model's severity alone.
Health symptoms, suspected food poisoning, or a group becoming ill
deterministically raise the result to N3; branch aliases are resolved from the
transcript after normalization. The classifier runs before auto-reply so
N2/N3 handoffs can acknowledge safely and still trigger the alert path.

## 2026-11-26: voice receptionist transfer control

ElevenLabs SIP transfer and Yeastar call control are separate mechanisms.
Internal queue handoffs should use Yeastar OpenAPI (`call/transfer`) with the
unique inbound `channel_id` returned by `call/query` or event 30011, not a
provider-side REFER and not a conversation-id guess. The handoff must match
the configured AI extension plus caller number, save `yeastar_call_handoffs`
with the real PBX `call_id`, and fail closed if multiple channels match.

`transfer_method` remains `sip` by default for existing tenants. Yeastar API
mode is opt-in and should only be enabled where OpenAPI credentials, event 30011
and the extension dial permission are already configured.

## 2026-12-05: AI reply conversation limit

The AI automatic-reply ceiling spans `ai_configs`' database check, the
`/api/ai/config` validator and the settings UI. Do not raise only one layer:
the current supported range is 1-50, with migration 215 replacing the original
1-20 constraint without editing migration 029.

## 2026-12-05: critical alert severity and SMTP delivery

Routine disputed charges, incorrect tickets and billing complaints are N2;
only explicit fraud or another serious risk justifies N3. The SMTP helper must
verify Nodemailer's accepted/rejected recipient arrays before an outbox row is
marked sent, otherwise provider rejection looks like a successful delivery.

## 2026-12-05: critical case branch persistence

Critical-case branch detection must scan older conversation history while
classification still receives only the latest turns. Persist a newly inferred
branch even when the AI case level is unchanged, and preserve the stored branch
when a later classification cannot resolve one.

## 2026-12-05: cross-line booking duplicate guard

Duplicate booking coordination is tenant- and contact-scoped and uses a
normalized scope, service and start time across internal appointments, flows,
AgendaPro and voice reservations. Same requests block atomically; a different
scope within two minutes requires explicit customer confirmation. Online agents
receive `duplicate_booking_request` notifications with both line identities.
