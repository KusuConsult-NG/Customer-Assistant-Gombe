/**
 * Code-Level Enforcement of Non-Negotiable Rules (Part 2):
 *
 *  1. Safe Writes: Refuse `create-ticket`, `create-booking`, or
 *     `update-caller-profile` in code if the caller's last utterance starts
 *     with "No" (or a clear refusal) to a read-back confirmation.
 *  2. Grounding: Detect unsearched office/leadership/fee claims when
 *     `search-knowledge` has not been invoked in the current turn.
 */

const NEGATIVE_START_RE =
  /^\s*(?:no|nope|nah|don't|do\s+not|stop|cancel|wait|hold\s+on|not\s+yet|that's\s+wrong|wrong|incorrect)\b/i;

export interface WriteConfirmationCheck {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly speak?: string;
}

/**
 * Enforce Safe Writes in code: refuse any write mutation when the caller's
 * last words start with "No" or an explicit refusal.
 */
export function checkSafeWriteConfirmation(
  action: 'create_ticket' | 'create_booking' | 'update_caller_profile',
  opts: {
    callerLastUtterance?: string | null;
    summaryConfirmed?: boolean;
    isActiveEmergency?: boolean;
  },
): WriteConfirmationCheck {
  // Active life-threatening emergencies bypass read-back delay for safety.
  if (opts.isActiveEmergency) return { allowed: true };

  const last = (opts.callerLastUtterance ?? '').trim();
  if (last && NEGATIVE_START_RE.test(last)) {
    const label =
      action === 'create_ticket'
        ? 'registering that report'
        : action === 'create_booking'
        ? 'confirming that booking'
        : 'saving those profile details';
    return {
      allowed: false,
      reason: 'caller_declined_confirmation',
      speak: `Understood — I have held off on ${label}. Please tell me what you would like to correct or change.`,
    };
  }

  if (opts.summaryConfirmed === false) {
    return {
      allowed: false,
      reason: 'summary_not_confirmed',
      speak: 'Before I save this, please let me read back the details so you can confirm they are accurate.',
    };
  }

  return { allowed: true };
}

/**
 * Grounding guard: checks whether an assistant draft makes specific factual
 * claims about offices, leadership names, fees, or project figures without
 * having run `search-knowledge` first.
 */
const FACT_CLAIM_RE =
  /\b(commissioner\s+for|director\s+general\s+is|governor\s+is|costs?\s+(?:₦|\d[\d,]*\s*naira)|office\s+is\s+located\s+at|helpline\s+is\s+\d|percent\s+complete|million\s+litres|megawatt)\b/i;

export function shouldHoldUnsearchedFactClaim(
  assistantDraft: string,
  searchKnowledgeCalledInTurn: boolean,
): boolean {
  if (searchKnowledgeCalledInTurn) return false;
  return FACT_CLAIM_RE.test(assistantDraft ?? '');
}
