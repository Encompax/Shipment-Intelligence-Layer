import React, { useEffect, useMemo, useState } from "react";
import {
  executeApprovedSilLoadTransition,
  fetchSilGovernanceDecisions,
  fetchSilLoadExplanation,
  proposeSilLoadTransition,
  resendSilExecutionReport,
  sendSilAssistantMessage,
} from "../api/client";

type Props = {
  loadId: string;
  currentState: string;
  allowedTransitions: string[];
  onExecuted: () => Promise<void> | void;
};

type Proposal = { signalId: string; nextState: string };
// Plain-language decision state from SIL's backend (governedExecution.decisionView).
type DecisionView = { state: string; label: string; canExecute: boolean; final: boolean; note: string | null; failedAttempts: number };

const NOT_SUBMITTED: DecisionView = { state: "NOT_SUBMITTED", label: "Not submitted", canExecute: false, final: false, note: null, failedAttempts: 0 };
const WAITING: DecisionView = { state: "WAITING", label: "Waiting for approval", canExecute: false, final: false, note: null, failedAttempts: 0 };
type ConversationMessage = { id: string; role: "operator" | "assistant"; text: string; evidence?: string[] };

const starterPrompts = [
  "What risks should I review?",
  "Explain the valid next action",
  "Suggest an operational improvement",
];

export default function SilLoadAssistant({ loadId, currentState, allowedTransitions, onExecuted }: Props) {
  const [summary, setSummary] = useState("");
  const [nextState, setNextState] = useState(allowedTransitions[0] || "");
  const [rationale, setRationale] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [view, setView] = useState<DecisionView>(NOT_SUBMITTED);
  const [reportPending, setReportPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [operatorInput, setOperatorInput] = useState("");
  const [conversation, setConversation] = useState<ConversationMessage[]>([]);
  const [providerLabel, setProviderLabel] = useState("Assistant ready");

  useEffect(() => {
    setSummary("");
    setProposal(null);
    setView(NOT_SUBMITTED);
    setReportPending(null);
    setMessage(null);
    setNextState(allowedTransitions[0] || "");
    setRationale("");
    setOperatorInput("");
    setConversation([{
      id: `welcome-${loadId}`,
      role: "assistant",
      text: `I am ready to help review ${loadId}. Ask about operational risk, lifecycle options, or improvement ideas.`,
    }]);
    setProviderLabel("Assistant ready");
  }, [loadId]);

  useEffect(() => {
    if (!allowedTransitions.includes(nextState)) setNextState(allowedTransitions[0] || "");
  }, [allowedTransitions, nextState]);

  const approved = view.canExecute;
  const statusLabel = useMemo(() => view.label, [view]);

  async function explain() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await fetchSilLoadExplanation(loadId);
      setSummary(result.summary || "No explanation is available.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Explanation unavailable");
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(text = operatorInput) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    const operatorEntry: ConversationMessage = { id: `operator-${Date.now()}`, role: "operator", text: trimmed };
    setConversation((current) => [...current, operatorEntry]);
    setOperatorInput("");
    setBusy(true);
    setMessage(null);
    try {
      const result = await sendSilAssistantMessage(loadId, trimmed);
      setProviderLabel(result.agent?.provider === "OPENAI" ? (result.agent.modelRef || "OpenAI") : "Manual fallback");
      setConversation((current) => [...current, {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        text: result.response || "No advisory response is available.",
        evidence: result.evidence || [],
      }]);
      const draftedState = result.actionDraft?.parameters?.nextState;
      if (draftedState && allowedTransitions.includes(draftedState)) {
        setNextState(draftedState);
        setRationale(result.actionDraft.rationale || "");
        setMessage("A transition draft was prepared below. Review it before submitting.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Assistant response unavailable");
    } finally {
      setBusy(false);
    }
  }

  async function refreshDecision() {
    if (!proposal) return;
    try {
      const result = await fetchSilGovernanceDecisions();
      const decision = (result.decisions || []).find((item: any) => item.event?.signalId === proposal.signalId);
      const next: DecisionView = decision?.view || WAITING;
      // Once Encompax has decided, the "sent" message no longer applies.
      if (next.state !== "WAITING") setMessage((current) => (current?.startsWith("Proposal sent") ? null : current));
      setView(next);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Governance status unavailable");
    }
  }

  useEffect(() => {
    // Keep checking until Encompax approves or the proposal reaches a final state.
    if (!proposal || approved || view.final) return;
    void refreshDecision();
    const timer = window.setInterval(() => void refreshDecision(), 10000);
    return () => window.clearInterval(timer);
  }, [proposal?.signalId, approved, view.final]);

  async function propose() {
    if (!nextState || rationale.trim().length < 12) {
      setMessage("Add a rationale of at least 12 characters.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await proposeSilLoadTransition(loadId, nextState, rationale.trim());
      setProposal({ signalId: result.signalId, nextState });
      setView(WAITING);
      setMessage("Proposal sent to Encompax. Your organization's approvers review it in Encompax.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Proposal failed");
    } finally {
      setBusy(false);
    }
  }

  async function execute() {
    if (!proposal || !approved) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await executeApprovedSilLoadTransition(loadId, proposal.signalId, proposal.nextState, [
        "operator confirmed approved SIL assistant action",
      ]);
      const confirmed = Boolean(result.executionReport?.confirmed);
      setMessage(confirmed
        ? `Load moved to ${proposal.nextState}. Encompax has it on record.`
        : `Load moved to ${proposal.nextState}. Encompax hasn't confirmed it yet; send the report again.`);
      setReportPending(confirmed ? null : proposal.signalId);
      setProposal(null);
      setView({ ...NOT_SUBMITTED, state: "EXECUTED", label: "Carried out", final: true });
      await onExecuted();
    } catch (error) {
      // A failed attempt is reported to Encompax; the approval stays for a retry
      // until the attempt limit, so refresh the state.
      setMessage(error instanceof Error ? error.message : "Approved action failed");
      await refreshDecision();
    } finally {
      setBusy(false);
    }
  }

  async function resendReport() {
    if (!reportPending) return;
    setBusy(true);
    setMessage(null);
    try {
      await resendSilExecutionReport(reportPending);
      setReportPending(null);
      setMessage("Encompax has the change on record.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Report not sent");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="sil-assistant" id="sil-load-assistant" aria-label="SIL operations assistant">
      <div className="sil-assistant-heading">
        <div>
          <span>SIL Assistant</span>
          <strong>Operator support workspace</strong>
        </div>
        <div className="sil-assistant-badges">
          <span className="sil-assistant-provider">{providerLabel}</span>
          <span className={`sil-assistant-status status-${view.state.toLowerCase()}`}>{statusLabel}</span>
        </div>
      </div>

      <div className="sil-assistant-conversation" aria-live="polite">
        {conversation.map((entry) => (
          <article key={entry.id} className={`sil-assistant-message-row ${entry.role}`}>
            <span>{entry.role === "operator" ? "You" : "SIL Assistant"}</span>
            <p>{entry.text}</p>
            {entry.evidence?.length ? <small>{entry.evidence.join(" | ")}</small> : null}
          </article>
        ))}
      </div>

      <div className="sil-assistant-prompts">
        {starterPrompts.map((prompt) => (
          <button type="button" key={prompt} onClick={() => void sendMessage(prompt)} disabled={busy}>{prompt}</button>
        ))}
      </div>

      <div className="sil-assistant-editor">
        <textarea
          value={operatorInput}
          onChange={(event) => setOperatorInput(event.target.value)}
          placeholder={`Ask about ${loadId}, share an idea, or request a draft action...`}
          maxLength={2000}
          disabled={busy}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void sendMessage();
            }
          }}
        />
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void sendMessage()} disabled={busy || !operatorInput.trim()}>
          Send
        </button>
      </div>

      <div className="sil-assistant-action-heading">
        <div>
          <span>Governed action draft</span>
          <strong>{summary || `Review ${loadId} in ${currentState} before proposing a transition.`}</strong>
        </div>
        <button type="button" className="btn btn-sm" onClick={explain} disabled={busy}>Refresh evidence</button>
      </div>

      <div className="sil-assistant-controls">
        <select value={nextState} onChange={(event) => setNextState(event.target.value)} disabled={busy || !allowedTransitions.length}>
          {!allowedTransitions.length && <option value="">No transition available</option>}
          {allowedTransitions.map((state) => <option key={state} value={state}>{state.replaceAll("_", " ")}</option>)}
        </select>
        <input
          value={rationale}
          onChange={(event) => setRationale(event.target.value)}
          placeholder="Reason for this action"
          disabled={busy || Boolean(proposal)}
        />
        {!proposal && (
          <button type="button" className="btn btn-primary btn-sm" onClick={propose} disabled={busy || !nextState}>Propose</button>
        )}
        {proposal && !approved && !view.final && (
          <button type="button" className="btn btn-sm" onClick={refreshDecision} disabled={busy}>Check status</button>
        )}
        {proposal && view.final && (
          <button type="button" className="btn btn-sm" onClick={() => { setProposal(null); setView(NOT_SUBMITTED); setRationale(""); }} disabled={busy}>New proposal</button>
        )}
        {proposal && approved && (
          <button type="button" className="btn btn-primary btn-sm" onClick={execute} disabled={busy}>
            {view.failedAttempts ? "Try again" : "Execute approved"}
          </button>
        )}
        {!proposal && reportPending && (
          <button type="button" className="btn btn-sm" onClick={resendReport} disabled={busy}>Send report again</button>
        )}
      </div>
      {proposal && (view.note || view.failedAttempts > 0) && (
        <small className="sil-assistant-message">
          {view.note ? `Approver note: ${view.note}` : ""}
          {view.note && view.failedAttempts ? " · " : ""}
          {view.failedAttempts ? `Failed attempts: ${view.failedAttempts} of 3` : ""}
        </small>
      )}
      {message && <small className="sil-assistant-message" role="status">{message}</small>}
    </section>
  );
}
