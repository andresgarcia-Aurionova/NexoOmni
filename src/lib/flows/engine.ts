/**
 * Flow runner.
 *
 * The single entry point `dispatchInboundToFlows` is called by the
 * WhatsApp webhook on every inbound message *for an account that has
 * opted into the Flows beta*. It decides whether the message belongs
 * to an active conversation flow (advance it) or matches the entry
 * trigger of an active flow (start a new run) — and reports back to
 * the webhook so the webhook knows whether to also fire automations.
 *
 * Architecture in a sentence: the runner walks the customer through
 * a DB-stored node graph, suspending only at nodes that need
 * customer input. Each tap or text reply wakes it back up.
 *
 * What lives here vs elsewhere:
 *   - Pure decision logic (which button matched, where to advance to,
 *     when to fallback) — here.
 *   - DB shape (table reads/writes) — here.
 *   - Meta API calls — `meta-send.ts` (engineSendInteractive*).
 *   - Policy resolution (reprompt vs handoff vs end) — `fallback.ts`.
 *   - Type definitions — `types.ts`.
 *
 * The event-based duplicate check is not atomic. Variable captures use
 * compare-and-set, but the runner as a whole is not serialized: effects in
 * other node types may still race before the optimistic node update.
 */

import { supabaseAdmin } from "./admin-client";
import { randomUUID } from "node:crypto";
import {
  flowSendButtons,
  flowSendList,
  flowSendMedia,
  flowSendText,
  matchNumberedOption,
} from "./channel-send";
import { decideFallback, resolveFallbackPolicy } from "./fallback";
import { interpolateVars } from "./interpolate-vars";
import { isCurrentOrFutureDate } from "./date-input";
import { timeMinutes } from "./time-input";
import { matchAllowedInput } from "./allowed-input";
import { normalizeFlowCapture } from "./input-validation";
import { classifyFlowSentiment, decideFlowAiInput, decideFlowAiTurn } from "./ai-assist";
import { duplicateBookingQuestion } from "@/lib/bookings/duplicate-guard";
import {
  bookFlowAppointment,
  loadOfferedSlots,
  matchOfferConfirmation,
  matchShortOfferConfirmation,
  matchSecureOffer,
  offerClaimVarKey,
  offerConfirmationVarKey,
  offerPendingVarKey,
  offerTokenVarKey,
  secureOfferCode,
  slotsVarKey,
  type OfferedSlot,
} from "./appointments";
import type { ChannelType } from "@/types";
import { addContactTagAndDispatch } from "@/lib/contacts/tag-events";
import { removeContactTag } from "@/lib/contacts/tag-write";
import {
  type CollectInputNodeConfig,
  type ConditionNodeConfig,
  type BookAppointmentNodeConfig,
  type OfferSlotsNodeConfig,
  type DispatchInboundInput,
  type DispatchInboundResult,
  type FlowNodeRow,
  type FlowRow,
  type FlowRunRow,
  type ParsedInbound,
  type SendButtonsNodeConfig,
  type SendListNodeConfig,
  type SendMediaNodeConfig,
  type SendMessageNodeConfig,
  type SetTagNodeConfig,
  type StartNodeConfig,
  type KeywordTriggerConfig,
} from "./types";

// ============================================================
// Pure helpers — extracted so engine.test.ts can exercise them
// without a Supabase / Meta mock.
// ============================================================

/**
 * Given a node + the customer's reply_id, return the next_node_key
 * to advance to, or `null` if no option matches.
 */
export function matchReplyId(
  node: { node_type: string; config: Record<string, unknown> },
  reply_id: string,
): string | null {
  if (node.node_type === "send_buttons") {
    const cfg = node.config as unknown as SendButtonsNodeConfig;
    const hit = cfg.buttons?.find((b) => b.reply_id === reply_id);
    return hit?.next_node_key ?? null;
  }
  if (node.node_type === "send_list") {
    const cfg = node.config as unknown as SendListNodeConfig;
    for (const section of cfg.sections ?? []) {
      const hit = section.rows?.find((r) => r.reply_id === reply_id);
      if (hit) return hit.next_node_key;
    }
    return null;
  }
  return null;
}

/**
 * A flow with no channel scope runs everywhere. A scoped one refuses to
 * start when the channel is unknown: it was written for a specific inbox.
 */
export function flowMatchesChannel(
  channelTypes: string[] | null | undefined,
  channelType: string | null | undefined,
): boolean {
  if (!channelTypes || channelTypes.length === 0) return true;
  if (!channelType) return false;
  return channelTypes.includes(channelType);
}

export function flowMatchesConnector(configured: unknown, actual: string | null): boolean {
  if (configured === undefined) return true;
  return typeof configured === "string" && configured.length > 0 && configured === actual;
}

/**
 * The options of a menu node, in the order they were rendered — which is
 * the order a numbered plain-text fallback used on channels without
 * tappable buttons.
 */
export function menuOptions(node: {
  node_type: string;
  config: Record<string, unknown>;
}): { id: string; title: string }[] {
  if (node.node_type === "send_buttons") {
    const cfg = node.config as unknown as SendButtonsNodeConfig;
    return (cfg.buttons ?? []).map((b) => ({ id: b.reply_id, title: b.title }));
  }
  if (node.node_type === "send_list") {
    const cfg = node.config as unknown as SendListNodeConfig;
    return (cfg.sections ?? []).flatMap((section) =>
      (section.rows ?? []).map((r) => ({ id: r.reply_id, title: r.title })),
    );
  }
  return [];
}

/**
 * Case-insensitive contains/exact match against a list of keywords.
 * Used by the trigger evaluator. Stable enough that the v3 builder
 * UI can preview matches by passing canned strings.
 */
export function matchesKeywordTrigger(
  text: string,
  cfg: KeywordTriggerConfig,
): boolean {
  if (!text || !cfg.keywords?.length) return false;
  const matchType = cfg.match_type ?? "contains";
  const haystack = cfg.case_sensitive ? text : text.toLowerCase();
  for (const raw of cfg.keywords) {
    if (!raw) continue;
    const needle = cfg.case_sensitive ? raw : raw.toLowerCase();
    if (matchType === "exact" ? haystack === needle : haystack.includes(needle)) {
      return true;
    }
  }
  return false;
}

/** Nodes that advance to a next_node_key without waiting for input. */
export function isAutoAdvancing(node_type: string): boolean {
  return (
    node_type === "start" ||
    node_type === "send_message" ||
    node_type === "send_media" ||
    node_type === "condition" ||
    node_type === "set_tag"
  );
}

/** Nodes that send a prompt and suspend awaiting a customer reply. */
export function isSuspending(node_type: string): boolean {
  return (
    node_type === "send_buttons" ||
    node_type === "send_list" ||
    node_type === "collect_input"
  );
}

/** Nodes that end the run. */
export function isTerminal(node_type: string): boolean {
  return node_type === "handoff" || node_type === "end";
}

/**
 * Evaluate a `condition` node's predicate against the current run
 * state. Exported pure for unit testing — the engine wraps it with a
 * DB lookup for `tag` / `contact_field` subjects.
 */
export function evaluateConditionPredicate(args: {
  operator: ConditionNodeConfig["operator"];
  /**
   * Resolved value of the subject. `undefined` means the subject is
   * absent (no var with that key / no such tag / contact field is
   * null). Pure function: caller does the DB lookup.
   */
  subjectValue: string | undefined;
  /** The configured comparison value, when applicable. */
  configValue: string | undefined;
}): boolean {
  switch (args.operator) {
    case "present":
      return args.subjectValue !== undefined && args.subjectValue !== "";
    case "absent":
      return args.subjectValue === undefined || args.subjectValue === "";
    case "equals":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue === (args.configValue ?? "");
    case "contains":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue.includes(args.configValue ?? "");
  }
}

// ============================================================
// DB I/O — wrapped in tiny helpers so the dispatch flow stays
// readable. Errors surface as thrown — the entry point catches.
// ============================================================

type AdminClient = ReturnType<typeof supabaseAdmin>;

async function loadActiveRunForConversation(
  db: AdminClient,
  accountId: string,
  contactId: string,
  conversationId: string,
  strict = false,
): Promise<FlowRunRow | null> {
  const { data, error } = await db
    .from("flow_runs")
    .select("*")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("conversation_id", conversationId)
    .eq("status", "active")
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) {
    console.error("[flows] loadActiveRunForConversation error:", error.message);
    if (strict) throw error;
    return null;
  }
  const rows = (data as FlowRunRow[] | null) ?? [];
  return rows[0] ?? null;
}

async function loadFlow(
  db: AdminClient,
  flowId: string,
): Promise<FlowRow | null> {
  const { data, error } = await db
    .from("flows")
    .select("*")
    .eq("id", flowId)
    .maybeSingle();
  if (error) {
    console.error("[flows] loadFlow error:", error.message);
    return null;
  }
  return (data as FlowRow | null) ?? null;
}

/**
 * Load every node of a flow in one round trip and key them by
 * `node_key`. The advance loop is then in-memory — a 5-node
 * auto-advancing chain costs one SELECT, not five.
 *
 * Returns an empty map on error so the caller can still dispatch
 * cleanly (every subsequent .get() returns undefined → the run
 * fails with node_not_found, same as the old per-node lookup).
 */
async function loadAllNodes(
  db: AdminClient,
  flowId: string,
): Promise<Map<string, FlowNodeRow>> {
  const { data, error } = await db
    .from("flow_nodes")
    .select("*")
    .eq("flow_id", flowId);
  if (error) {
    console.error("[flows] loadAllNodes error:", error.message);
    return new Map();
  }
  const map = new Map<string, FlowNodeRow>();
  for (const row of (data ?? []) as FlowNodeRow[]) {
    map.set(row.node_key, row);
  }
  return map;
}

async function logEvent(
  db: AdminClient,
  flowRunId: string,
  event_type:
    | "started"
    | "node_entered"
    | "message_sent"
    | "reply_received"
    | "fallback_fired"
    | "handoff"
    | "timeout"
    | "error"
    | "completed",
  node_key: string | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await db.from("flow_run_events").insert({
    flow_run_id: flowRunId,
    event_type,
    node_key,
    payload,
  });
  if (error) {
    // Logging failure is non-fatal — surface but don't throw.
    console.error("[flows] logEvent error:", error.message);
  }
}

/**
 * Idempotency check — has a `reply_received` event with this Meta
 * message_id already been recorded for any of this conversation's flow
 * runs? If yes, the inbound is a duplicate (Meta retry) and we
 * exit without re-advancing.
 *
 * Scope the check to the conversation so different provider lines
 * cannot suppress one another's replies.
 */
async function isDuplicateInbound(
  db: AdminClient,
  accountId: string,
  contactId: string,
  conversationId: string,
  metaMessageId: string,
): Promise<boolean> {
  // Include historical runs to catch retries after a run ends.
  const { data: runs } = await db
    .from("flow_runs")
    .select("id")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("conversation_id", conversationId);
  if (!runs?.length) return false;
  const runIds = runs.map((r) => (r as { id: string }).id);

  const { count } = await db
    .from("flow_run_events")
    .select("id", { count: "exact", head: true })
    .in("flow_run_id", runIds)
    .eq("event_type", "reply_received")
    .filter("payload->>meta_message_id", "eq", metaMessageId);
  return (count ?? 0) > 0;
}

async function findEntryFlow(
  db: AdminClient,
  accountId: string,
  message: ParsedInbound,
  isFirstInbound: boolean,
  channelType: ChannelType | undefined,
  conversationId: string,
): Promise<FlowRow | null> {
  // Only text messages can match an entry trigger. Interactive replies
  // are responses to existing prompts; they never start a new flow.
  if (message.kind !== "text") return null;

  // Pull all active flows for this account. Active set is bounded
  // (the builder discourages double-trigger overlap; partial index
  // makes the lookup index-supported).
  const { data: flows, error } = await db
    .from("flows")
    .select("*")
    .eq("account_id", accountId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error || !flows) return null;

  const typed = flows as FlowRow[];
  let connector: string | null | undefined;
  for (const flow of typed) {
    if (!flowMatchesChannel(flow.channel_types, channelType)) continue;
    const matchesTrigger = flow.trigger_type === "keyword"
      ? matchesKeywordTrigger(message.text, flow.trigger_config as KeywordTriggerConfig)
      : flow.trigger_type === "first_inbound_message" && isFirstInbound;
    if (!matchesTrigger) continue;
    const config = flow.trigger_config as Record<string, unknown>;
    const configuredConnector = config?.connector_id;
    if (configuredConnector !== undefined && connector === undefined) {
      const { data: conversation, error: conversationError } = await db
        .from("conversations")
        .select("connector_id")
        .eq("account_id", accountId)
        .eq("id", conversationId)
        .maybeSingle();
      if (conversationError) throw conversationError;
      connector = typeof conversation?.connector_id === "string" ? conversation.connector_id : null;
    }
    if (!flowMatchesConnector(configuredConnector, connector ?? null)) continue;
    return flow;
  }
  return null;
}

// ============================================================
// Node executors — each handles ONE node type. send_buttons and
// send_list also persist `last_prompt_message_id` so the inbox
// thread can quote the prompt the customer is replying to.
// ============================================================

async function sendButtonsAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendButtonsNodeConfig;
  const { message_id: whatsapp_message_id } = await flowSendButtons({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: cfg.text,
    headerText: cfg.header_text,
    footerText: cfg.footer_text,
    buttons: cfg.buttons.map((b) => ({ id: b.reply_id, title: b.title })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_buttons",
    whatsapp_message_id,
  });
  // Look up our internal message id so we can stash it on the run.
  // Cheap — indexed on `messages.message_id`.
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function sendListAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendListNodeConfig;
  const { message_id: whatsapp_message_id } = await flowSendList({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: cfg.text,
    buttonLabel: cfg.button_label,
    headerText: cfg.header_text,
    footerText: cfg.footer_text,
    sections: cfg.sections.map((s) => ({
      title: s.title,
      rows: s.rows.map((r) => ({
        id: r.reply_id,
        title: r.title,
        description: r.description,
      })),
    })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_list",
    whatsapp_message_id,
  });
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function queueImmediateHandoffAnalysis(db: AdminClient, run: FlowRunRow): Promise<void> {
  if (!run.conversation_id) return;
  const { data: config, error: configError } = await db.from("ai_configs")
    .select("conversation_analysis_enabled, analysis_on_transfer")
    .eq("account_id", run.account_id).maybeSingle();
  if (configError) {
    console.error("[flows] could not read handoff analysis policy:", configError.message);
    return;
  }
  if (!config?.conversation_analysis_enabled || !config.analysis_on_transfer) return;
  const { error } = await db.rpc("queue_ai_analysis_job", {
    p_account_id: run.account_id,
    p_conversation_id: run.conversation_id,
    p_trigger: "transfer",
    p_delay: "0 minutes",
  });
  if (error) console.error("[flows] immediate handoff analysis enqueue failed:", error.message);
}

async function executeHandoff(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<void> {
  const cfg = node.config as { assign_to?: string; note?: string; save_note_to_conversation?: boolean };
  if (cfg.save_note_to_conversation === true) {
    const body = typeof cfg.note === "string" ? interpolateVars(cfg.note, run.vars).trim() : "";
    if (!run.conversation_id || !body || body.length > 2000) {
      console.error("[flows] handoff conversation note is missing a conversation, empty, or too long.");
      await logEvent(db, run.id, "error", node.node_key, { reason: "handoff_conversation_note_invalid" });
    } else {
      const { error } = await db.from("conversation_internal_notes").insert({
        account_id: run.account_id,
        conversation_id: run.conversation_id,
        author_user_id: run.user_id,
        body,
        kind: "note",
      });
      if (error) {
        console.error("[flows] could not save handoff conversation note:", error.message);
        await logEvent(db, run.id, "error", node.node_key, { reason: "handoff_conversation_note_failed" });
      }
    }
  }
  const convUpdate: Record<string, unknown> = {
    status: "pending",
    updated_at: new Date().toISOString(),
  };
  if (cfg.assign_to) convUpdate.assigned_agent_id = cfg.assign_to;
  if (run.conversation_id) {
    const { error } = await db
      .from("conversations")
      .update(convUpdate)
      .eq("account_id", run.account_id)
      .eq("id", run.conversation_id);
    if (error) console.error("[flows] handoff conversation update failed:", error.message);
    else await queueImmediateHandoffAnalysis(db, run);
  }
  await logEvent(db, run.id, "handoff", node.node_key, {
    note: cfg.note ?? null,
    assigned_to: cfg.assign_to ?? null,
  });
  await endRun(db, run.id, "handed_off", "handoff_node");
}

/**
 * Resolve a condition node's subject value from DB / run state, then
 * call the pure `evaluateConditionPredicate`. Splits out so the
 * predicate itself stays unit-testable without a Supabase mock.
 *
 * Subject sources:
 *   - `var` → `flow_runs.vars[subject_key]` (captured by collect_input
 *     or http_fetch in v2).
 *   - `tag` → present iff `contact_tags(contact_id, tag_id)` exists.
 *     `subject_key` IS the tag UUID; the SELECT returns 1 row or 0.
 *   - `contact_field` → one of name/email/phone/company on `contacts`.
 */
async function evaluateConditionNode(
  db: AdminClient,
  run: FlowRunRow,
  cfg: ConditionNodeConfig,
): Promise<boolean> {
  let subjectValue: string | undefined;
  if (cfg.subject === "var") {
    const v = run.vars[cfg.subject_key];
    subjectValue = typeof v === "string" ? v : v === undefined ? undefined : String(v);
  } else if (cfg.subject === "tag") {
    const { count } = await db
      .from("contact_tags")
      .select("contact_id", { count: "exact", head: true })
      .eq("contact_id", run.contact_id!)
      .eq("tag_id", cfg.subject_key);
    // For tags, "present" really is the only meaningful test — the
    // `present`/`absent` operators are the natural fit. equals/contains
    // against a tag UUID would still work mechanically (compare its
    // existence to the value).
    subjectValue = (count ?? 0) > 0 ? cfg.subject_key : undefined;
  } else {
    const ALLOWED = ["name", "email", "phone", "company"] as const;
    type AllowedField = (typeof ALLOWED)[number];
    if (!ALLOWED.includes(cfg.subject_key as AllowedField)) {
      throw new Error(`unsupported contact_field: ${cfg.subject_key}`);
    }
    const { data } = await db
      .from("contacts")
      .select(cfg.subject_key)
      .eq("id", run.contact_id!)
      .maybeSingle();
    const raw = (data as Record<string, unknown> | null)?.[cfg.subject_key];
    subjectValue = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  }
  return evaluateConditionPredicate({
    operator: cfg.operator,
    subjectValue,
    configValue: cfg.value,
  });
}

async function endRun(
  db: AdminClient,
  runId: string,
  status: "completed" | "handed_off" | "timed_out" | "failed",
  reason: string,
): Promise<void> {
  const { error } = await db
    .from("flow_runs")
    .update({
      status,
      ended_at: new Date().toISOString(),
      end_reason: reason,
    })
    .eq("id", runId)
    .eq("status", "active");
  if (error) console.error("[flows] endRun error:", error.message);
}

async function applyGuardedOfferFallback(
  db: AdminClient,
  run: FlowRunRow,
  action: "reprompt" | "ignore" | "handoff" | "end",
  newReprompts: number,
  reason: "fallback" | "selection_failed" | "reprompt_failed" | "offer_send_failed",
): Promise<"applied" | "stale" | "failed"> {
  const { data, error } = await db.rpc("apply_guarded_offer_fallback", {
    p_account_id: run.account_id,
    p_run_id: run.id,
    p_expected_node_key: run.current_node_key,
    p_expected_vars: run.vars,
    p_expected_reprompt_count: run.reprompt_count,
    p_new_reprompt_count: newReprompts,
    p_action: action,
    p_reason: reason,
  });
  if (error || typeof data !== "boolean") {
    console.error("[flows] guarded offer action failed:", error?.message ?? "invalid result");
    return "failed";
  }
  if (data && action === "handoff") await queueImmediateHandoffAnalysis(db, run);
  return data ? "applied" : "stale";
}

async function updateVarsIfCurrent(
  db: AdminClient,
  run: FlowRunRow,
  vars: Record<string, unknown>,
  resetReprompts: boolean,
  requireCurrentState = false,
): Promise<{ saved: boolean; error: { message: string } | null }> {
  if (run.vars.__guarded_appointments !== true && !requireCurrentState) {
    const update: { vars: Record<string, unknown>; reprompt_count?: number } = { vars };
    if (resetReprompts) update.reprompt_count = 0;
    const { data, error } = await db.from("flow_runs").update(update)
      .eq("id", run.id).eq("account_id", run.account_id).eq("status", "active").select("id");
    return { saved: !error && (data?.length ?? 0) > 0, error };
  }
  const { data, error } = await db.rpc("update_flow_run_vars_if_current", {
    p_account_id: run.account_id,
    p_run_id: run.id,
    p_expected_node_key: run.current_node_key,
    p_expected_vars: run.vars,
    p_new_vars: vars,
    p_reset_reprompts: resetReprompts,
  });
  if (error) return { saved: false, error };
  if (typeof data !== "boolean") {
    return { saved: false, error: { message: "Invalid flow state update result" } };
  }
  return { saved: data, error: null };
}

// ============================================================
// The synchronous advance loop. Walks through auto-advance nodes
// until it hits one that suspends (send_buttons/send_list) or
// terminates (handoff/end). Each suspending node persists the
// new current_node_key before returning.
// ============================================================

async function advanceFromNodeKey(
  db: AdminClient,
  run: FlowRunRow,
  startNodeKey: string,
  nodes: Map<string, FlowNodeRow>,
): Promise<{ outcome: "advanced" | "completed" | "handed_off" | "processing_failed" }> {
  let currentKey: string | null = startNodeKey;
  // Defensive cap — if a flow has a cycle (which the validator
  // SHOULD catch but doesn't yet in v1), we bail rather than loop.
  for (let safety = 0; safety < 64; safety += 1) {
    if (!currentKey) {
      await logEvent(db, run.id, "error", null, {
        reason: "next_node_key was null mid-advance",
      });
      await endRun(db, run.id, "failed", "missing_next_node");
      return { outcome: "completed" };
    }
    const node: FlowNodeRow | null = nodes.get(currentKey) ?? null;
    if (!node) {
      await logEvent(db, run.id, "error", currentKey, {
        reason: "node_not_found",
      });
      await endRun(db, run.id, "failed", "node_not_found");
      return { outcome: "completed" };
    }
    await logEvent(db, run.id, "node_entered", node.node_key, {
      node_type: node.node_type,
    });

    if (node.node_type === "start") {
      currentKey = (node.config as unknown as StartNodeConfig).next_node_key;
      continue;
    }
    if (node.node_type === "send_message") {
      const cfg = node.config as unknown as SendMessageNodeConfig;
      if (run.vars.__guarded_appointments === true) {
        const { data: active, error } = await db.from("flow_runs").select("id")
          .eq("id", run.id).eq("account_id", run.account_id).eq("status", "active")
          .eq("current_node_key", run.current_node_key).maybeSingle();
        if (error || !active) {
          if (error) console.error("[flows] could not verify active run before sending:", error.message);
          await logEvent(db, run.id, "error", node.node_key, { reason: "guarded_message_run_unavailable" });
          return { outcome: "completed" };
        }
      }
      try {
        const { message_id: whatsapp_message_id } = await flowSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.text, run.vars),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_message",
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_text_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        const key = run.current_node_key;
        const token = key && run.vars[offerTokenVarKey(key)];
        if (run.vars.__guarded_appointments === true && key && typeof token === "string"
            && run.vars[offerClaimVarKey(key)] === token) {
          const { data, error } = await db.rpc("handoff_guarded_appointment_send_failure", {
            p_account_id: run.account_id, p_run_id: run.id, p_expected_node_key: key,
            p_expected_vars: run.vars, p_message_node_key: node.node_key,
          });
          if (error || typeof data !== "boolean") {
            console.error("[flows] appointment message failure handoff failed:", error?.message ?? "invalid result");
            return { outcome: "processing_failed" };
          }
          return { outcome: data ? "handed_off" : "completed" };
        }
        await endRun(db, run.id, "failed", "send_text_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_media") {
      const cfg = node.config as unknown as SendMediaNodeConfig;
      try {
        const { message_id: whatsapp_message_id } = await flowSendMedia({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          mediaType: cfg.media_type,
          mediaUrl: cfg.media_url,
          caption: cfg.caption
            ? interpolateVars(cfg.caption, run.vars)
            : undefined,
          filename: cfg.filename,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_media",
          media_type: cfg.media_type,
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_media_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_media_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "collect_input") {
      // Send the prompt and suspend. Customer's next TEXT reply will
      // wake us up via handleReplyForActiveRun's collect_input branch.
      const cfg = node.config as unknown as CollectInputNodeConfig;
      try {
        const { message_id: whatsapp_message_id } = await flowSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.prompt_text, run.vars),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "collect_input",
          whatsapp_message_id,
        });
        const { data: msg } = await db
          .from("messages")
          .select("id")
          .eq("message_id", whatsapp_message_id)
          .maybeSingle();
        await db
          .from("flow_runs")
          .update({
            last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
          })
          .eq("id", run.id);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "collect_input_prompt_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "collect_input_prompt_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "condition") {
      const cfg = node.config as unknown as ConditionNodeConfig;
      let branch: "true" | "false";
      try {
        branch = (await evaluateConditionNode(db, run, cfg))
          ? "true"
          : "false";
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "condition_evaluation_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "condition_evaluation_failed");
        return { outcome: "completed" };
      }
      currentKey =
        branch === "true" ? cfg.true_next : cfg.false_next;
      await logEvent(db, run.id, "node_entered", node.node_key, {
        condition_result: branch,
        advancing_to: currentKey,
      });
      continue;
    }
    if (node.node_type === "set_tag") {
      const cfg = node.config as unknown as SetTagNodeConfig;
      try {
        if (cfg.mode === "add") {
          await addContactTagAndDispatch({
            db,
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
            context: {
              conversation_id: run.conversation_id ?? undefined,
              vars: run.vars,
            },
          });
        } else {
          await removeContactTag(db, {
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
          });
        }
      } catch (err) {
        // Non-fatal — log + advance. A tag-write failure shouldn't
        // strand the customer mid-flow.
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "set_tag_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_buttons") {
      await sendButtonsAndSuspend(db, run, node);
      // Persist the new current_node_key via optimistic UPDATE.
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "send_list") {
      await sendListAndSuspend(db, run, node);
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "offer_slots") {
      const cfg = node.config as unknown as OfferSlotsNodeConfig;
      let availability: Awaited<ReturnType<typeof loadOfferedSlots>>;
      try {
        availability = await loadOfferedSlots(db, run.account_id, cfg, run.vars);
      } catch (error) {
        console.error("[flows] could not load appointment availability:", error);
        await logEvent(db, run.id, "error", node.node_key, { reason: "availability_load_failed" });
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      const { slots, hasSchedule, invalidPreference } = availability;
      if (invalidPreference) {
        console.error("[flows] invalid appointment preference for run", run.id);
        await logEvent(db, run.id, "error", node.node_key, { reason: "invalid_appointment_preference" });
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      if (slots.length === 0) {
        await logEvent(db, run.id, "node_entered", node.node_key, {
          node_type: "offer_slots",
          reason: hasSchedule ? "no_availability" : "no_schedule",
        });
        if (!cfg.no_availability_next) {
          await endRun(db, run.id, "completed", "no_availability");
          return { outcome: "completed" };
        }
        currentKey = cfg.no_availability_next;
        continue;
      }

      // The options are dynamic, so the run has to remember what it offered
      // before it can map the answer back to an instant.
      const nextNode = nodes.get(cfg.next_node_key);
      const secureOffer = nextNode?.node_type === "book_appointment"
        && (nextNode.config as unknown as BookAppointmentNodeConfig).idempotent_booking === true;
      const localTimes = new Set(slots.map((slot) => `${slot.localDate} ${slot.localTime}`));
      if (cfg.ai_assist === true && (!secureOffer || run.vars.__flow_ai_enabled !== true
          || !cfg.ai_confirmation_text?.includes("{{vars.offer_date}}")
          || !cfg.ai_confirmation_text.includes("{{vars.offer_time}}")
          || slots.some((slot) => !slot.localDate || !slot.localTime)
          || localTimes.size !== slots.length)) {
        console.error("[flows] natural appointment selection is not configured safely.");
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      if (secureOffer && run.vars.__guarded_appointments !== true) {
        console.error("[flows] protected booking requires a newly started guarded run:", run.id);
        await logEvent(db, run.id, "error", node.node_key, { reason: "unguarded_appointment_run" });
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      const offerToken = randomUUID();
      const vars = {
        ...run.vars,
        [slotsVarKey(node.node_key)]: slots,
        ...(secureOffer ? {
          [offerTokenVarKey(node.node_key)]: offerToken,
          [offerPendingVarKey(node.node_key)]: offerToken,
        } : {}),
      };
      if (secureOffer) {
        delete vars[offerClaimVarKey(node.node_key)];
        delete vars[offerConfirmationVarKey(node.node_key)];
      }
      let savedOffer: boolean;
      let saveOfferError: { message: string } | null;
      if (secureOffer) {
        const { data, error } = await db.rpc("prepare_guarded_appointment_offer", {
          p_account_id: run.account_id, p_run_id: run.id,
          p_expected_node_key: run.current_node_key, p_expected_vars: run.vars,
          p_offer_node_key: node.node_key, p_new_vars: vars,
        });
        savedOffer = data === true && !error;
        saveOfferError = error ?? (typeof data === "boolean" ? null : { message: "Invalid offer preparation result" });
      } else {
        const result = await updateVarsIfCurrent(db, run, vars, false);
        savedOffer = result.saved;
        saveOfferError = result.error;
      }
      if (saveOfferError) {
        console.error("[flows] could not save appointment offer:", saveOfferError.message);
        await logEvent(db, run.id, "error", node.node_key, { reason: "appointment_offer_save_failed" });
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      if (!savedOffer) {
        await logEvent(db, run.id, "error", node.node_key, { reason: "stale_appointment_offer" });
        return { outcome: "advanced" };
      }
      run.vars = vars;
      if (secureOffer) run.current_node_key = node.node_key;

      const common = {
        accountId: run.account_id,
        userId: run.user_id,
        conversationId: run.conversation_id!,
        contactId: run.contact_id!,
        bodyText: interpolateVars(cfg.text, run.vars),
      };
      let sent: { message_id: string };
      try {
        sent = secureOffer
          ? await flowSendText({
              accountId: run.account_id, userId: run.user_id,
              conversationId: run.conversation_id!, contactId: run.contact_id!,
              text: `${common.bodyText}\n\n${slots.map((slot, index) =>
                `${index + 1}. ${slot.title}${cfg.ai_assist === true ? "" : ` (${secureOfferCode(offerToken)})`}`,
              ).join("\n")}`,
            })
          : slots.length <= 3
            ? await flowSendButtons({
                ...common,
                buttons: slots.map((slot) => ({ id: slot.id, title: slot.title })),
              })
            : await flowSendList({
                ...common,
                buttonLabel: "Ver horarios",
                sections: [
                  {
                    title: "Horarios disponibles",
                    rows: slots.map((slot) => ({ id: slot.id, title: slot.title })),
                  },
                ],
              });
      } catch (error) {
        console.error("[flows] could not send appointment offer:", error);
        await logEvent(db, run.id, "error", node.node_key, { reason: "appointment_offer_send_failed" });
        if (secureOffer) {
          const handoff = await applyGuardedOfferFallback(db, run, "handoff", run.reprompt_count, "offer_send_failed");
          return { outcome: handoff === "applied" ? "handed_off" : handoff === "failed" ? "processing_failed" : "completed" };
        }
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      await logEvent(db, run.id, "message_sent", node.node_key, {
        node_type: "offer_slots",
        offered: slots.length,
        whatsapp_message_id: sent.message_id,
      });
      if (secureOffer) {
        const sentVars = { ...run.vars };
        delete sentVars[offerPendingVarKey(node.node_key)];
        const { saved, error } = await updateVarsIfCurrent(db, run, sentVars, false);
        if (error) {
          console.error("[flows] could not record appointment offer delivery:", error.message);
          await logEvent(db, run.id, "error", node.node_key, { reason: "appointment_offer_delivery_save_failed" });
        } else if (saved) {
          run.vars = sentVars;
        }
        return { outcome: "advanced" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "book_appointment") {
      const cfg = node.config as unknown as BookAppointmentNodeConfig;
      if (cfg.idempotent_booking === true && run.vars.__guarded_appointments !== true) {
        console.error("[flows] protected booking requires a newly started guarded run:", run.id);
        await logEvent(db, run.id, "error", node.node_key, { reason: "unguarded_appointment_run" });
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      let result: Awaited<ReturnType<typeof bookFlowAppointment>>;
      try {
        result = await bookFlowAppointment(db, {
          accountId: run.account_id,
          userId: run.user_id,
          contactId: run.contact_id!,
          conversationId: run.conversation_id!,
          flowRunId: run.id,
          nodeKey: node.node_key,
          expectedNodeKey: run.current_node_key,
          expectedOfferToken: run.current_node_key && typeof run.vars[offerTokenVarKey(run.current_node_key)] === "string"
            ? String(run.vars[offerTokenVarKey(run.current_node_key)])
            : undefined,
          cfg,
          vars: run.vars,
        });
      } catch (error) {
        console.error("[flows] appointment booking failed:", error);
        await logEvent(db, run.id, "error", node.node_key, { reason: "appointment_booking_failed" });
        await executeHandoff(db, run, node);
        return { outcome: "handed_off" };
      }
      await logEvent(db, run.id, "node_entered", node.node_key, {
        node_type: "book_appointment",
        booked: result.ok,
        reason: result.ok ? null : result.reason,
        appointment_id: result.ok ? result.appointmentId : null,
      });
      if (!result.ok) {
        if (result.reason === "duplicate") {
          await flowSendText({
            accountId: run.account_id,
            userId: run.user_id,
            conversationId: run.conversation_id!,
            contactId: run.contact_id!,
            text: duplicateBookingQuestion(result.duplicate),
          });
          await logEvent(db, run.id, "handoff", node.node_key, {
            reason: "duplicate_booking_request",
            duplicate_event_id: result.duplicate.event_id,
          });
          await executeHandoff(db, run, node);
          return { outcome: "handed_off" };
        }
        if (cfg.idempotent_booking && result.reason !== "conflict") {
          await executeHandoff(db, run, node);
          return { outcome: "handed_off" };
        }
        if (!cfg.conflict_next) {
          await endRun(db, run.id, "completed", result.reason ?? "booking_failed");
          return { outcome: "completed" };
        }
        currentKey = cfg.conflict_next;
        continue;
      }
      if (cfg.reference_var_key) {
        const vars = { ...run.vars, [cfg.reference_var_key]: result.appointmentId };
        const { saved: updated, error } = await updateVarsIfCurrent(db, run, vars, false);
        if (error) {
          console.error("[flows] could not save appointment reference:", error.message);
          await logEvent(db, run.id, "error", node.node_key, {
            reason: "appointment_reference_save_failed",
            appointment_id: result.appointmentId,
          });
          await executeHandoff(db, run, node);
          return { outcome: "handed_off" };
        }
        if (!updated) {
          console.error("[flows] appointment reference not saved because the run is no longer active:", result.appointmentId);
          await logEvent(db, run.id, "error", node.node_key, {
            reason: "appointment_reference_run_inactive",
            appointment_id: result.appointmentId,
          });
          return { outcome: "completed" };
        }
        run.vars = vars;
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "handoff") {
      await executeHandoff(db, run, node);
      return { outcome: "handed_off" };
    }
    if (node.node_type === "end") {
      await logEvent(db, run.id, "completed", node.node_key);
      await endRun(db, run.id, "completed", "end_node");
      return { outcome: "completed" };
    }
    // Unknown node type — shouldn't happen given the CHECK constraint.
    await logEvent(db, run.id, "error", node.node_key, {
      reason: `unknown_node_type:${node.node_type}`,
    });
    await endRun(db, run.id, "failed", "unknown_node_type");
    return { outcome: "completed" };
  }
  // Safety break — log + fail.
  await logEvent(db, run.id, "error", currentKey, {
    reason: "advance_loop_safety_break",
  });
  await endRun(db, run.id, "failed", "advance_loop_overflow");
  return { outcome: "completed" };
}

/**
 * Optimistic UPDATE — only advance current_node_key when it matches
 * the value we read at the top of dispatch. If another webhook beat
 * us, the row's pointer has already moved and our UPDATE returns
 * zero rows; we treat that as a no-op and let the other run continue.
 */
async function advanceCurrentNodeKey(
  db: AdminClient,
  runId: string,
  expectedOldKey: string | null,
  newKey: string,
): Promise<boolean> {
  // PostgREST: when expectedOldKey is null we can't `.eq` (would match
  // any row); use `.is('current_node_key', null)` instead.
  let q = db
    .from("flow_runs")
    .update({
      current_node_key: newKey,
      last_advanced_at: new Date().toISOString(),
    })
    .eq("id", runId)
    .eq("status", "active");
  if (expectedOldKey === null) {
    q = q.is("current_node_key", null);
  } else {
    q = q.eq("current_node_key", expectedOldKey);
  }
  const { data, error } = await q.select("id");
  if (error) {
    console.error("[flows] advanceCurrentNodeKey error:", error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

// ============================================================
// Public entry point — the webhook calls this on every inbound.
// ============================================================

export async function dispatchInboundToFlows(
  input: DispatchInboundInput & { isFirstInboundMessage: boolean; allowNewRuns?: boolean },
): Promise<DispatchInboundResult> {
  const db = supabaseAdmin();
  try {
    const activeRun = await loadActiveRunForConversation(
      db,
      input.accountId,
      input.contactId,
      input.conversationId,
      input.allowNewRuns === false,
    );

    // Idempotency — only matters if there's already a run for this
    // conversation. For new runs, the partial unique index catches duplicate
    // starts at INSERT time.
    if (activeRun) {
      const dupe = await isDuplicateInbound(
        db,
        input.accountId,
        input.contactId,
        input.conversationId,
        input.message.meta_message_id,
      );
      if (dupe) {
        return {
          consumed: true,
          flow_run_id: activeRun.id,
          outcome: "duplicate_inbound_ignored",
        };
      }
      // One SELECT for the whole flow's nodes — advance loop is now
      // in-memory. See loadAllNodes.
      const nodes = await loadAllNodes(db, activeRun.flow_id);
      if (activeRun.vars.__flow_ai_enabled === true) {
        try {
          return await handleAiFlowReply(db, activeRun, input, nodes);
        } catch (error) {
          console.error("[flows] AI dispatch failed:", error instanceof Error ? error.message : error);
          return { consumed: true, flow_run_id: activeRun.id, outcome: "processing_failed" };
        }
      }
      return handleReplyForActiveRun(db, activeRun, input.message, nodes, input.channelType);
    }

    // Outside configured business hours, existing runs may finish, but no
    // new run should start before the closure notice is dispatched.
    if (input.allowNewRuns === false) {
      return { consumed: false, outcome: "no_match" };
    }

    // No active run → look for a flow whose entry trigger matches.
    const flow = await findEntryFlow(
      db,
      input.accountId,
      input.message,
      input.isFirstInboundMessage,
      input.channelType,
      input.conversationId,
    );
    if (!flow || !flow.entry_node_id) {
      return { consumed: false, outcome: "no_match" };
    }
    const nodes = await loadAllNodes(db, flow.id);
    return startNewRun(db, flow, input, nodes);
  } catch (err) {
    console.error(
      "[flows] dispatchInboundToFlows threw:",
      err instanceof Error ? err.message : err,
    );
    if (input.allowNewRuns === false) throw err;
    return { consumed: false, outcome: "no_match" };
  }
}

async function handleAiFlowReply(
  db: AdminClient,
  run: FlowRunRow,
  input: DispatchInboundInput,
  nodes: Map<string, FlowNodeRow>,
  retried = false,
): Promise<DispatchInboundResult> {
  const nodeKey = run.current_node_key;
  if (!nodeKey || !run.conversation_id || !run.contact_id) {
    console.error("[flows] AI run is missing its node or conversation.");
    return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
  }
  const { data, error } = await db.rpc("claim_flow_ai_turn", {
    p_account_id: run.account_id, p_run_id: run.id, p_node_key: nodeKey,
    p_inbound_message_id: input.message.meta_message_id,
  });
  const claim = Array.isArray(data) ? data[0] : null;
  if (error || !claim || typeof claim.outcome !== "string") {
    console.error("[flows] AI turn claim failed:", error?.message ?? "invalid result");
    return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
  }
  if (claim.outcome === "duplicate") {
    return { consumed: true, flow_run_id: run.id, outcome: "duplicate_inbound_ignored" };
  }
  if (claim.outcome === "stale") {
    if (!retried) {
      const current = await loadActiveRunForConversation(
        db, input.accountId, input.contactId, input.conversationId, true,
      );
      if (current && current.id === run.id && current.vars.__flow_ai_enabled === true) {
        return handleAiFlowReply(db, current, input, nodes, true);
      }
    }
    return { consumed: true, flow_run_id: run.id, outcome: "stale_inbound_ignored" };
  }
  if (claim.outcome === "handed_off") {
    return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
  }
  if (claim.outcome !== "claimed"
      || typeof claim.turn_id !== "string" || typeof claim.turn_node_key !== "string") {
    console.error("[flows] AI turn claim returned an invalid state.");
    return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
  }
  const turnId = claim.turn_id;
  const turnNode = claim.turn_node_key;
  const handoff = async (): Promise<DispatchInboundResult> => {
    const result = await db.rpc("handoff_flow_ai_turn", {
      p_account_id: run.account_id, p_run_id: run.id, p_turn_id: turnId,
      p_node_key: turnNode, p_stalled_only: false,
    });
    if (result.error || typeof result.data !== "boolean") {
      console.error("[flows] AI handoff failed:", result.error?.message ?? "invalid result");
      return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
    }
    if (result.data) await queueImmediateHandoffAnalysis(db, run);
    return { consumed: true, flow_run_id: run.id,
      outcome: result.data ? "handed_off" : "stale_inbound_ignored" };
  };
  try {
    const node = nodes.get(nodeKey);
    if (!node) {
      console.error("[flows] AI turn node is unavailable.");
      return handoff();
    }
    let aiReplyId: string | undefined;
    let aiAnswer: string | undefined;
    let aiCapturedValue: string | undefined;
    let aiSentiment: string | undefined;
    let aiMenuDate: string | undefined;
    let aiOfferedSlot: OfferedSlot | undefined;
    let aiConfirmedSlotId: string | undefined;
    if (node.config.ai_assist === true && input.message.kind === "text"
        && (node.node_type === "send_buttons" || node.node_type === "send_list")) {
      if (input.channelType !== "whatsapp" && input.channelType !== "zernio_whatsapp") {
        console.error("[flows] AI assistance is restricted to WhatsApp.");
        return handoff();
      }
      const options = menuOptions(node);
      const directMatch = matchNumberedOption(input.message.text, options);
      if (!directMatch) {
        const dateOptions = node.config.ai_capture_next_date === true && run.vars.__guarded_appointments === true
          ? options.flatMap((option) => {
            const target = nodes.get(matchReplyId(node, option.id) ?? "");
            if (target?.node_type !== "collect_input") return [];
            const cfg = target.config as unknown as CollectInputNodeConfig;
            if (!cfg.ai_assist || !cfg.date_not_past || cfg.time_24h || !cfg.date_timezone?.trim()
                || !cfg.var_key || cfg.save_contact_note) return [];
            return [{
              id: option.id,
              today: new Intl.DateTimeFormat("en-GB", { timeZone: cfg.date_timezone.trim() }).format(new Date()),
            }];
          })
          : [];
        const decision = await decideFlowAiTurn({
          accountId: run.account_id, conversationId: run.conversation_id,
          turnId, text: input.message.text,
          prompt: typeof node.config.text === "string" ? node.config.text : "",
          options, ...(dateOptions.length ? { dateOptions } : {}),
        });
        if (decision.action === "handoff") return handoff();
        if (decision.action === "answer") aiAnswer = decision.text;
        if (decision.action === "route") {
          aiReplyId = decision.reply_id;
          aiMenuDate = decision.requested_date;
        }
      }
    }
    if (node.config.ai_assist === true && node.node_type === "collect_input"
        && input.message.kind === "text") {
      if (input.channelType !== "whatsapp" && input.channelType !== "zernio_whatsapp") {
        console.error("[flows] AI assistance is restricted to WhatsApp.");
        return handoff();
      }
      const cfg = node.config as unknown as CollectInputNodeConfig;
      if (cfg.ai_sentiment_var_key !== undefined) {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cfg.ai_sentiment_var_key)
            || cfg.ai_sentiment_var_key.startsWith("__") || cfg.ai_sentiment_var_key === cfg.var_key
            || cfg.var_key.startsWith("__")
            || cfg.save_contact_note || cfg.date_not_past || cfg.time_24h || cfg.allowed_values
            || cfg.capture_format || cfg.accept_image) {
          throw new Error("Flow sentiment configuration is invalid.");
        }
        aiSentiment = await classifyFlowSentiment({
          accountId: run.account_id, conversationId: run.conversation_id,
          turnId, text: input.message.text,
        });
        if (aiSentiment === "handoff") return handoff();
        aiCapturedValue = input.message.text;
      } else {
        if (cfg.date_not_past && !cfg.date_timezone?.trim()) {
          throw new Error("Flow AI date timezone is missing.");
        }
        const dateToday = cfg.date_not_past
          ? new Intl.DateTimeFormat("en-GB", { timeZone: cfg.date_timezone?.trim() }).format(new Date())
          : undefined;
        const decision = await decideFlowAiInput({
          accountId: run.account_id, conversationId: run.conversation_id,
          turnId, text: input.message.text, prompt: cfg.prompt_text,
          allowedValues: cfg.allowed_values, dateToday, time24h: cfg.time_24h,
        });
        if (decision.action === "handoff") return handoff();
        if (decision.action === "answer") aiAnswer = decision.text;
        if (decision.action === "capture") aiCapturedValue = decision.value;
        if (decision.action === "unknown") aiCapturedValue = "";
      }
    }
    if (node.config.ai_assist === true && node.node_type === "offer_slots"
        && input.message.kind === "text") {
      if (input.channelType !== "whatsapp" && input.channelType !== "zernio_whatsapp") {
        throw new Error("Natural appointment selection is restricted to WhatsApp.");
      }
      const cfg = node.config as unknown as OfferSlotsNodeConfig;
      const next = nodes.get(cfg.next_node_key);
      const token = run.vars[offerTokenVarKey(nodeKey)];
      const slots = run.vars[slotsVarKey(nodeKey)];
      if (run.vars.__guarded_appointments !== true || next?.node_type !== "book_appointment"
          || (next.config as unknown as BookAppointmentNodeConfig).idempotent_booking !== true
          || typeof token !== "string" || !Array.isArray(slots)
          || run.vars[offerPendingVarKey(nodeKey)] === token
          || !cfg.ai_confirmation_text?.includes("{{vars.offer_date}}")
          || !cfg.ai_confirmation_text.includes("{{vars.offer_time}}")) {
        throw new Error("Natural appointment offer is unavailable or incomplete.");
      }
      const offered: OfferedSlot[] = slots;
      const pending = run.vars[offerConfirmationVarKey(nodeKey)];
      if (pending && typeof pending === "object" && !Array.isArray(pending)) {
        const selected = pending as Record<string, unknown>;
        const slot = offered.find((item) => item.id === selected.slotId);
        if (selected.token === token && slot && slot.localDate === selected.date
            && slot.localTime === selected.time
            && typeof slot.localDate === "string" && typeof slot.localTime === "string"
            && (matchOfferConfirmation(input.message.text, slot.localDate, slot.localTime)
              || (cfg.ai_allow_short_confirmation === true && matchShortOfferConfirmation(input.message.text)))) {
          aiConfirmedSlotId = slot.id;
        }
      }
      if (!aiConfirmedSlotId) {
        const options = offered.map((slot) => ({ id: slot.id, title: slot.title }));
        const direct = matchNumberedOption(input.message.text, options);
        const decision = direct ? { action: "route" as const, reply_id: direct }
          : await decideFlowAiTurn({
            accountId: run.account_id, conversationId: run.conversation_id,
            turnId, text: input.message.text, prompt: cfg.text, options,
          });
        if (decision.action === "handoff") return handoff();
        if (decision.action === "answer") aiAnswer = decision.text;
        if (decision.action === "route") {
          aiOfferedSlot = offered.find((slot) => slot.id === decision.reply_id);
          if (!aiOfferedSlot?.localDate || !aiOfferedSlot.localTime) {
            throw new Error("Selected appointment option has no local date or time.");
          }
        }
      }
    }
    const active = await db.rpc("is_flow_ai_turn_active", {
      p_account_id: run.account_id, p_run_id: run.id,
      p_turn_id: turnId, p_node_key: turnNode,
    });
    if (active.error || typeof active.data !== "boolean") {
      console.error("[flows] AI turn verification failed:", active.error?.message ?? "invalid result");
      return handoff();
    }
    if (!active.data) return { consumed: true, flow_run_id: run.id, outcome: "stale_inbound_ignored" };
    let result: DispatchInboundResult;
    if (aiOfferedSlot) {
      const cfg = node.config as unknown as OfferSlotsNodeConfig;
      const vars = {
        ...run.vars,
        [offerConfirmationVarKey(nodeKey)]: {
          token: run.vars[offerTokenVarKey(nodeKey)], slotId: aiOfferedSlot.id,
          date: aiOfferedSlot.localDate, time: aiOfferedSlot.localTime,
        },
      };
      const saved = await updateVarsIfCurrent(db, run, vars, true);
      if (saved.error || !saved.saved) {
        console.error("[flows] natural appointment selection save failed:", saved.error?.message ?? "stale state");
        return handoff();
      }
      run.vars = vars;
      run.reprompt_count = 0;
      const stillActive = await db.rpc("is_flow_ai_turn_active", {
        p_account_id: run.account_id, p_run_id: run.id,
        p_turn_id: turnId, p_node_key: turnNode,
      });
      if (stillActive.error || typeof stillActive.data !== "boolean") {
        console.error("[flows] natural appointment turn verification failed:", stillActive.error?.message ?? "invalid result");
        return handoff();
      }
      if (!stillActive.data) return handoff();
      await logEvent(db, run.id, "reply_received", nodeKey, {
        meta_message_id: input.message.meta_message_id,
        reply_kind: input.message.kind,
        text_length: input.message.kind === "text" ? input.message.text.length : null,
      });
      const sent = await flowSendText({
        accountId: run.account_id, userId: run.user_id,
        conversationId: run.conversation_id, contactId: run.contact_id,
        text: interpolateVars(cfg.ai_confirmation_text!, {
          ...run.vars, offer_date: aiOfferedSlot.localDate, offer_time: aiOfferedSlot.localTime,
        }),
      });
      await logEvent(db, run.id, "message_sent", nodeKey, {
        node_type: "offer_confirmation", whatsapp_message_id: sent.message_id,
      });
      result = { consumed: true, flow_run_id: run.id, outcome: "advanced" };
    } else if (aiAnswer !== undefined) {
      await flowSendText({
        accountId: run.account_id, userId: run.user_id,
        conversationId: run.conversation_id, contactId: run.contact_id, text: aiAnswer,
      });
      result = { consumed: true, flow_run_id: run.id, outcome: "advanced" };
    } else {
      if (node.node_type === "offer_slots" && node.config.ai_allow_short_confirmation === true
          && !aiConfirmedSlotId && run.vars[offerConfirmationVarKey(nodeKey)] !== undefined) {
        const vars = { ...run.vars };
        delete vars[offerConfirmationVarKey(nodeKey)];
        const saved = await updateVarsIfCurrent(db, run, vars, false);
        if (saved.error || !saved.saved) {
          console.error("[flows] pending confirmation reset failed:", saved.error?.message ?? "stale state");
          return handoff();
        }
        run.vars = vars;
      }
      result = await handleReplyForActiveRun(db, run, input.message, nodes, input.channelType, aiReplyId, aiCapturedValue, aiConfirmedSlotId, aiMenuDate, aiSentiment);
    }
    if (result.outcome === "processing_failed") return handoff();
    if (result.outcome === "stale_inbound_ignored") return handoff();
    const finished = await db.rpc("finish_flow_ai_turn", {
      p_account_id: run.account_id, p_run_id: run.id,
      p_turn_id: turnId, p_node_key: turnNode,
    });
    if (finished.error || finished.data !== true) {
      console.error("[flows] AI turn completion failed:", finished.error?.message ?? "stale turn");
      return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
    }
    return { ...result, consumed: true };
  } catch (error) {
    console.error("[flows] AI turn failed:", error instanceof Error ? error.message : error);
    return handoff();
  }
}

async function handleReplyForActiveRun(
  db: AdminClient,
  run: FlowRunRow,
  message: ParsedInbound,
  nodes: Map<string, FlowNodeRow>,
  channelType?: ChannelType,
  aiReplyId?: string,
  aiCapturedValue?: string,
  aiConfirmedSlotId?: string,
  aiMenuDate?: string,
  aiSentiment?: string,
): Promise<DispatchInboundResult> {
  // Note: we intentionally do NOT persist the raw customer text. A
  // `collect_input` prompt that asks "what's your card number?" would
  // otherwise leave the PAN sitting in flow_run_events.payload forever,
  // visible to anyone with access to the runs viewer or the events
  // table. Length is enough for "did they actually reply?" debugging;
  // for the captured value itself, the `node_entered` event already
  // records `captured_key` + `captured_length` after the var is stored.
  await logEvent(db, run.id, "reply_received", run.current_node_key, {
    meta_message_id: message.meta_message_id,
    reply_kind: message.kind,
    reply_id: message.kind === "interactive_reply" ? message.reply_id : null,
    text_length: message.kind === "text" ? message.text.length : null,
  });

  if (!run.current_node_key) {
    // Defensive — a run with status='active' but no current node is
    // malformed. Fail the run rather than spin.
    await endRun(db, run.id, "failed", "active_run_missing_current_node");
    return {
      consumed: true,
      flow_run_id: run.id,
      outcome: "no_match",
    };
  }

  const currentNode = nodes.get(run.current_node_key) ?? null;
  if (!currentNode) {
    await endRun(db, run.id, "failed", "current_node_not_found");
    return { consumed: true, flow_run_id: run.id, outcome: "no_match" };
  }
  if (currentNode.node_type === "collect_input"
      && currentNode.config.ai_sentiment_var_key !== undefined && !aiSentiment) {
    console.error("[flows] sentiment classification was not available.");
    if (run.conversation_id) {
      const { error } = await db.from("conversations")
        .update({ status: "pending", updated_at: new Date().toISOString() })
        .eq("account_id", run.account_id).eq("id", run.conversation_id);
      if (error) console.error("[flows] sentiment handoff failed:", error.message);
      else await queueImmediateHandoffAnalysis(db, run);
    }
    await endRun(db, run.id, "failed", "sentiment_unavailable");
    return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
  }

  // Two ways a reply can advance:
  //   1. Interactive button/list tap on a send_buttons/send_list node.
  //   2. Text reply on a collect_input node — capture into vars.
  //
  // Everything else falls through to the fallback policy below.
  let matched: string | null = null;
  if (currentNode.node_type === "offer_slots") {
    // The options were built at send time, so the answer is resolved against
    // what this run actually offered — not against the node's static config.
    const cfg = currentNode.config as unknown as OfferSlotsNodeConfig;
    const offered = (run.vars[slotsVarKey(currentNode.node_key)] ?? []) as OfferedSlot[];
    const nextNode = nodes.get(cfg.next_node_key);
    const secureOffer = nextNode?.node_type === "book_appointment"
      && (nextNode.config as unknown as BookAppointmentNodeConfig).idempotent_booking === true;
    const token = run.vars[offerTokenVarKey(currentNode.node_key)];
    if (secureOffer && typeof token === "string" && run.vars[offerClaimVarKey(currentNode.node_key)] === token) {
      await logEvent(db, run.id, "error", currentNode.node_key, { reason: "appointment_offer_already_claimed" });
      return { consumed: true, flow_run_id: run.id, outcome: "stale_inbound_ignored" };
    }
    const replyId = message.kind === "interactive_reply"
      ? message.reply_id
      : message.kind === "text"
        ? matchNumberedOption(message.text, offered.map((slot) => ({ id: slot.id, title: slot.title })))
        : null;
    const chosen = secureOffer
      ? message.kind === "text" && typeof token === "string"
        ? cfg.ai_assist === true
          ? offered.find((slot) => slot.id === aiConfirmedSlotId) ?? null
          : matchSecureOffer(message.text, offered, token)
        : null
      : offered.find((slot) => slot.id === replyId);
    if (chosen) {
      const vars = {
        ...run.vars,
        [cfg.var_key]: chosen.start,
        ...(secureOffer ? { [offerClaimVarKey(currentNode.node_key)]: token } : {}),
      };
      const { saved, error } = await updateVarsIfCurrent(db, run, vars, true);
      if (!error && !saved) {
        await logEvent(db, run.id, "error", currentNode.node_key, { reason: "stale_appointment_selection" });
        return { consumed: true, flow_run_id: run.id, outcome: "stale_inbound_ignored" };
      }
      if (error && secureOffer) {
        console.error("[flows] could not capture appointment selection:", error.message);
        await logEvent(db, run.id, "error", currentNode.node_key, { reason: "appointment_selection_save_failed" });
        const handoff = await applyGuardedOfferFallback(db, run, "handoff", run.reprompt_count, "selection_failed");
        return { consumed: true, flow_run_id: run.id,
          outcome: handoff === "applied" ? "handed_off" : handoff === "stale" ? "stale_inbound_ignored" : "processing_failed" };
      }
      if (!error) {
        run.vars = vars;
        run.reprompt_count = 0;
        await logEvent(db, run.id, "node_entered", currentNode.node_key, {
          chosen_slot: chosen.start,
        });
        matched = cfg.next_node_key;
      }
    }
  } else if (aiReplyId && (currentNode.node_type === "send_buttons" || currentNode.node_type === "send_list")) {
    matched = matchReplyId(currentNode, aiReplyId);
  } else if (
    message.kind === "interactive_reply" &&
    (currentNode.node_type === "send_buttons" ||
      currentNode.node_type === "send_list")
  ) {
    matched = matchReplyId(currentNode, message.reply_id);
  } else if (
    message.kind === "text" &&
    (currentNode.node_type === "send_buttons" ||
      currentNode.node_type === "send_list")
  ) {
    // Channels without tappable options got the menu as numbered text, so
    // the customer answers "2" (or types the option) instead of tapping.
    const replyId = matchNumberedOption(message.text, menuOptions(currentNode));
    matched = replyId ? matchReplyId(currentNode, replyId) : null;
  } else if (
    currentNode.node_type === "collect_input" &&
    (message.kind === "text" || (
      message.kind === "image" && currentNode.config.accept_image === true
      && (channelType === "whatsapp" || channelType === "zernio_whatsapp")
    ))
  ) {
    const cfg = currentNode.config as unknown as CollectInputNodeConfig;
    const rawCapture = message.kind === "text"
      ? (aiCapturedValue ?? message.text).trim()
      : message.kind === "image" && cfg.accept_image
        ? "Foto adjunta en esta conversación"
        : "";
    const matchedCapture = message.kind === "image"
      ? rawCapture
      : matchAllowedInput(rawCapture, cfg.allowed_values);
    const captured = matchedCapture === null ? null : normalizeFlowCapture(matchedCapture, cfg.capture_format);
    if (
      captured !== null && captured.length > 0 &&
      cfg.var_key &&
      (!cfg.time_24h || timeMinutes(captured) !== null) &&
      (!cfg.date_not_past || isCurrentOrFutureDate(captured, typeof cfg.date_timezone === "string" ? cfg.date_timezone.trim() : ""))
    ) {
      // Persist captured value + reset reprompt count atomically.
      const newVars = {
        ...run.vars,
        [cfg.var_key]: captured,
        ...(aiSentiment && cfg.ai_sentiment_var_key ? { [cfg.ai_sentiment_var_key]: aiSentiment } : {}),
      };
      let capErr: { message: string } | null = null;
      if (cfg.save_contact_note === true) {
        const result = await db.rpc("capture_flow_input_with_contact_note", {
          p_account_id: run.account_id,
          p_run_id: run.id,
          p_node_key: currentNode.node_key,
          p_message_id: message.meta_message_id,
          p_value: captured,
        });
        capErr = result.error;
        if (!capErr && result.data === false) {
          return { consumed: true, flow_run_id: run.id, outcome: "duplicate_inbound_ignored" };
        }
      } else {
        const result = await updateVarsIfCurrent(
          db, run, newVars, true,
          aiSentiment !== undefined || cfg.capture_format !== undefined || cfg.accept_image === true,
        );
        capErr = result.error;
        if (!capErr && !result.saved) {
          await logEvent(db, run.id, "error", currentNode.node_key, { reason: "stale_input_capture" });
          return { consumed: true, flow_run_id: run.id, outcome: "stale_inbound_ignored" };
        }
      }
      if (capErr && (aiSentiment || cfg.capture_format !== undefined || cfg.accept_image === true)) {
        console.error("[flows] validated input capture failed:", capErr.message);
        return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
      }
      if (capErr && (cfg.save_contact_note === true || run.vars.__guarded_appointments === true)) {
        console.error("[flows] input capture failed:", capErr.message);
        await logEvent(db, run.id, "error", currentNode.node_key, {
          reason: cfg.save_contact_note === true ? "contact_note_capture_failed" : "input_capture_failed",
        });
        await endRun(db, run.id, "failed",
          cfg.save_contact_note === true ? "contact_note_capture_failed" : "input_capture_failed");
        if (run.conversation_id) {
          const { error } = await db.from("conversations")
            .update({ status: "pending", updated_at: new Date().toISOString() })
            .eq("account_id", run.account_id).eq("id", run.conversation_id);
          if (error) console.error("[flows] contact note handoff failed:", error.message);
          else await queueImmediateHandoffAnalysis(db, run);
        }
        return { consumed: true, flow_run_id: run.id, outcome: "completed" };
      }
      if (!capErr) {
        // Mirror the UPDATE in-memory so downstream interpolation in
        // the advance loop sees the captured var without us having to
        // re-SELECT the whole row.
        run.vars = newVars;
        run.reprompt_count = 0;
        await logEvent(db, run.id, "node_entered", currentNode.node_key, {
          captured_key: cfg.var_key,
          captured_length: captured.length,
        });
        matched = cfg.next_node_key;
      }
    }
  }

  if (matched) {
    const next = nodes.get(matched);
    if (aiMenuDate && run.vars.__guarded_appointments === true && currentNode.config.ai_capture_next_date === true
        && next?.node_type === "collect_input") {
      const cfg = next.config as unknown as CollectInputNodeConfig;
      if (cfg.ai_assist === true && cfg.date_not_past === true && !cfg.time_24h && cfg.var_key
          && !cfg.save_contact_note && cfg.date_timezone?.trim()
          && matchAllowedInput(aiMenuDate, cfg.allowed_values) === aiMenuDate
          && isCurrentOrFutureDate(aiMenuDate, cfg.date_timezone.trim())) {
        const vars = { ...run.vars, [cfg.var_key]: aiMenuDate };
        const saved = await updateVarsIfCurrent(db, run, vars, true);
        if (saved.error || !saved.saved) {
          console.error("[flows] menu date capture failed:", saved.error?.message ?? "stale state");
          return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
        }
        run.vars = vars;
        run.reprompt_count = 0;
        await logEvent(db, run.id, "node_entered", next.node_key, {
          captured_key: cfg.var_key, captured_length: aiMenuDate.length,
        });
        matched = cfg.next_node_key;
      }
    }
    // Reset reprompt count on a successful match. Skip the write when
    // already 0 — the collect_input capture branch above already
    // zeroed it, and interactive-reply matches against a fresh run
    // (post-prior-reset) are also already 0. The previous re-read of
    // the whole row was needed only because we weren't mirroring the
    // capture UPDATE into the in-memory `run`; now that we do, the
    // local copy is the source of truth.
    if (run.reprompt_count !== 0) {
      const { error } = await db
        .from("flow_runs")
        .update({ reprompt_count: 0 })
        .eq("id", run.id);
      if (!error) run.reprompt_count = 0;
    }
    const outcome = await advanceFromNodeKey(db, run, matched, nodes);
    return {
      consumed: true,
      flow_run_id: run.id,
      outcome: outcome.outcome,
    };
  }

  // No match → fallback. Apply the policy.
  const policy = resolveFallbackPolicy(
    (await loadFlow(db, run.flow_id))?.fallback_policy,
  );
  const newReprompts = run.reprompt_count + 1;
  const action = decideFallback({ policy, reprompt_count: newReprompts });
  const offerNext = currentNode.node_type === "offer_slots"
    ? nodes.get((currentNode.config as unknown as OfferSlotsNodeConfig).next_node_key) : null;
  const guardedOffer = run.vars.__guarded_appointments === true
    && offerNext?.node_type === "book_appointment"
    && (offerNext.config as unknown as BookAppointmentNodeConfig).idempotent_booking === true;
  if (guardedOffer) {
    const applied = await applyGuardedOfferFallback(db, run, action.type, newReprompts, "fallback");
    if (applied !== "applied") {
      return { consumed: true, flow_run_id: run.id,
        outcome: applied === "stale" ? "stale_inbound_ignored" : "processing_failed" };
    }
    run.reprompt_count = newReprompts;
    if (action.type === "handoff") return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
    if (action.type === "end") return { consumed: true, flow_run_id: run.id, outcome: "completed" };
  } else {
    let update = db
      .from("flow_runs")
      .update({ reprompt_count: newReprompts })
      .eq("id", run.id);
    if (run.vars.__flow_ai_enabled === true) {
      update = update.eq("status", "active").eq("current_node_key", run.current_node_key);
      const { data, error } = await update.select("id");
      if (error) {
        console.error("[flows] AI fallback update failed:", error.message);
        return { consumed: true, flow_run_id: run.id, outcome: "processing_failed" };
      }
      if (!data?.length) {
        return { consumed: true, flow_run_id: run.id, outcome: "stale_inbound_ignored" };
      }
    } else {
      await update;
    }
    await logEvent(db, run.id, "fallback_fired", run.current_node_key, {
      action: action.type,
      reprompt_count: newReprompts,
    });
  }
  if (action.type === "ignore") {
    // Don't consume — let automations have a shot at it.
    return { consumed: false, flow_run_id: run.id, outcome: "no_match" };
  }
  if (action.type === "reprompt") {
    // Re-send the same prompt. Same node, no current_node_key change.
    if (currentNode.node_type === "send_buttons") {
      await sendButtonsAndSuspend(db, run, currentNode);
    } else if (currentNode.node_type === "send_list") {
      await sendListAndSuspend(db, run, currentNode);
    } else if (currentNode.node_type === "collect_input") {
      // Customer typed something we couldn't accept (empty after trim,
      // or var_key missing — rare). Re-send the prompt so they try again.
      const cfg = currentNode.config as unknown as CollectInputNodeConfig;
      try {
        await flowSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(
            typeof cfg.invalid_input_text === "string" && cfg.invalid_input_text.trim()
              ? cfg.invalid_input_text : cfg.prompt_text,
            run.vars,
          ),
        });
      } catch (err) {
        await logEvent(db, run.id, "error", currentNode.node_key, {
          reason: "reprompt_send_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        if (run.vars.__flow_ai_enabled === true) throw err;
      }
    } else if (currentNode.node_type === "offer_slots") {
      const cfg = currentNode.config as unknown as OfferSlotsNodeConfig;
      const next = nodes.get(cfg.next_node_key);
      const token = run.vars[offerTokenVarKey(currentNode.node_key)];
      const offered = (run.vars[slotsVarKey(currentNode.node_key)] ?? []) as OfferedSlot[];
      if (next?.node_type === "book_appointment"
          && (next.config as unknown as BookAppointmentNodeConfig).idempotent_booking === true
          && typeof token === "string" && offered.length > 0) {
        try {
          await flowSendText({
            accountId: run.account_id, userId: run.user_id,
            conversationId: run.conversation_id!, contactId: run.contact_id!,
            text: `${interpolateVars(cfg.text, run.vars)}\n\n${offered.map((slot, index) =>
              `${index + 1}. ${slot.title}${cfg.ai_assist === true ? "" : ` (${secureOfferCode(token)})`}`,
            ).join("\n")}`,
          });
        } catch (error) {
          console.error("[flows] could not resend appointment offer:", error);
          await logEvent(db, run.id, "error", currentNode.node_key, { reason: "appointment_offer_reprompt_failed" });
          if (guardedOffer) {
            const handoff = await applyGuardedOfferFallback(db, run, "handoff", run.reprompt_count, "reprompt_failed");
            return { consumed: true, flow_run_id: run.id,
              outcome: handoff === "applied" ? "handed_off" : handoff === "stale" ? "stale_inbound_ignored" : "processing_failed" };
          }
          await executeHandoff(db, run, currentNode);
          return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
        }
      }
    }
    return { consumed: true, flow_run_id: run.id, outcome: "fallback_fired" };
  }
  if (action.type === "handoff") {
    if (run.conversation_id) {
      const { error } = await db
        .from("conversations")
        .update({ status: "pending", updated_at: new Date().toISOString() })
        .eq("account_id", run.account_id).eq("id", run.conversation_id);
      if (error) console.error("[flows] fallback handoff failed:", error.message);
      else await queueImmediateHandoffAnalysis(db, run);
    }
    await logEvent(db, run.id, "handoff", run.current_node_key, {
      reason: "fallback_exhausted",
    });
    await endRun(db, run.id, "handed_off", "fallback_exhausted");
    return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
  }
  // action.type === 'end'
  await endRun(db, run.id, "completed", "fallback_exhausted_end");
  return { consumed: true, flow_run_id: run.id, outcome: "completed" };
}

async function startNewRun(
  db: AdminClient,
  flow: FlowRow,
  input: DispatchInboundInput,
  nodes: Map<string, FlowNodeRow>,
): Promise<DispatchInboundResult> {
  // INSERT — partial unique index `idx_one_active_run_per_conversation`
  // catches concurrent inserts with 23505. We catch and return as
  // consumed:true (the parallel webhook handles it).
  const { data: inserted, error: insErr } = await db
    .from("flow_runs")
    .insert({
      flow_id: flow.id,
      // Tenancy: NOT NULL post-017.
      account_id: flow.account_id,
      // Audit: preserves the flow's author on the run row for log
      // attribution.
      user_id: flow.user_id,
      contact_id: input.contactId,
      conversation_id: input.conversationId,
      status: "active",
      current_node_key: flow.entry_node_id,
      vars: {
        ...(Array.from(nodes.values()).some((node) =>
          node.node_type === "book_appointment"
            && (node.config as unknown as BookAppointmentNodeConfig).idempotent_booking === true,
        ) ? { __guarded_appointments: true } : {}),
        ...(Array.from(nodes.values()).some((node) =>
          (node.node_type === "send_buttons" || node.node_type === "send_list" || node.node_type === "collect_input" || node.node_type === "offer_slots")
            && node.config.ai_assist === true,
        ) ? { __flow_ai_enabled: true } : {}),
      },
    })
    .select("*")
    .maybeSingle();
  if (insErr) {
    // 23505 = unique_violation → another webhook is starting the run.
    const msg = insErr.message ?? "";
    if (msg.includes("23505") || msg.includes("duplicate key")) {
      return { consumed: true, outcome: "duplicate_inbound_ignored" };
    }
    console.error("[flows] startNewRun insert error:", insErr.message);
    return { consumed: false, outcome: "no_match" };
  }
  const run = inserted as FlowRunRow;
  await logEvent(db, run.id, "started", flow.entry_node_id, {
    flow_id: flow.id,
    trigger_type: flow.trigger_type,
    meta_message_id: input.message.meta_message_id,
  });
  // Bump the flow's execution counter — used by the builder UI to
  // surface "X runs since activation" on the flow card.
  //
  // Atomic RPC (migration 012) rather than read-modify-write: two
  // concurrent webhooks starting runs for different contacts on the
  // same flow would otherwise both read N and both write N+1, losing
  // a count. Mirrors the automations engine's use of
  // `increment_automation_execution_count` (migration 007).
  const { error: incErr } = await db.rpc("increment_flow_execution_count", {
    p_flow_id: flow.id,
  });
  if (incErr) {
    // Non-fatal — the run itself succeeded; only the counter is off.
    console.error("[flows] execution_count rpc error:", incErr.message);
  }

  // Run the advance loop starting from the entry node.
  const outcome = await advanceFromNodeKey(db, run, flow.entry_node_id!, nodes);
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: outcome.outcome === "advanced" ? "started" : outcome.outcome,
  };
}
