// Maps database / RPC error text to generic, client-safe message codes. Never echoes raw messages.
export function safeError(message: string) {
  // Plan checks first: their text must not be mistaken for the global daily budget.
  if (message.includes('Plan generation limit reached')) return 'msg.generation.planLimit';
  if (message.includes('Plan monthly budget used up')) return 'msg.generation.planBudget';
  if (message.includes('Plan model unavailable')) return 'msg.generation.planModel';
  if (message.includes('Plan model limit reached')) return 'msg.generation.planModelLimit';
  if (message.includes('budget exhausted')) return 'msg.generation.budgetExhausted';
  if (message.includes('Personal daily generation limit')) return 'msg.generation.personalLimit';
  if (message.includes('media quota')) return 'msg.generation.quota';
  if (message.includes('Generation model unavailable')) return 'msg.generation.modelUnavailable';
  if (message.includes('forbidden') || message.includes('42501')) return 'msg.generation.forbidden';
  if (message.includes('Idempotency key conflict')) return 'msg.generation.keyConflict';
  return 'msg.generation.queueFailed';
}
