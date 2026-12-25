/**
 * Accessible name that contains the visible text (WCAG 2.5.3 Label in Name, CHG-163).
 *
 * A voice-control user says what they see ("click Clock in"). When a translated
 * label such as "Marcar la entrada de Ana" does not contain the button's visible
 * "Marcar entrada", the command finds nothing. Translations drift, so the rule is
 * kept in code: the label is used as it is when it already contains the visible
 * text (case, accents and punctuation aside), else the visible text goes first.
 */
const words = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function labelInName(visible: string, label: string): string {
  const shown = words(visible);
  if (!shown) return label;
  if (` ${words(label)} `.includes(` ${shown} `)) return label;
  return label ? `${visible}, ${label}` : visible;
}
