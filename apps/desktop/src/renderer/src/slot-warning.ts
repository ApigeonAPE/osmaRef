import { formatExpectedSlots, type SlotCheckResult } from '@osmaref/domain';

type TranslateFn = (source: string, params?: Record<string, string | number>) => string;

/** Formats a non-ok `SlotCheckResult` into a localized short warning label, or null when valid. */
export function formatSlotIssue(result: SlotCheckResult, t: TranslateFn): string | null {
  switch (result.kind) {
    case 'ok':
      return null;
    case 'not_in_match':
      return t('Not in match');
    case 'wrong_slot':
      return t('Incorrect slot ({slots})', {
        slots: formatExpectedSlots(result.expectedSlots),
      });
    case 'wrong_team':
      return t('Wrong team ({team})', {
        team: t(result.expectedSide === 'red' ? 'Red team' : 'Blue team'),
      });
    case 'wrong_slot_and_team':
      return t('Incorrect slot ({slots}), wrong team ({team})', {
        slots: formatExpectedSlots(result.expectedSlots),
        team: t(result.expectedSide === 'red' ? 'Red team' : 'Blue team'),
      });
  }
}
