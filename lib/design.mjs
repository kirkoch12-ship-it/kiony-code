// Optional context: quota fitting can drop it without losing the user's request.
export function designHint(prompt, editsHTML = false) {
  const game = /игр(?:а|у|ы|е|ой|ушк)|платформер|гонк[иу]|\b(game|platformer)\b/i.test(prompt);
  const web = /сайт|лендинг|интерфейс|дизайн|вёрстк|верстк|страниц[ауые]|дашборд|макет|портфолио|хтмл|\b(html|website|landing page|dashboard|ui|web app|layout)\b/i.test(prompt);
  if (!game && !web && !editsHTML) return '';
  if (!/созда|сдела|сверста|разработ|нарису|напиш|придум|улучш|передела|оформ|обнов|адаптир|хочу|нуж[ен]|\b(build|create|make|design|redesign|style|improve|generate)\b/i.test(prompt)
      && !/дизайн|макет|лендинг|редизайн|\bui\b/i.test(prompt)) return '';
  return '\nFor visual work, infer audience, purpose and primary action from the brief. Respect references and existing style. Ask one question only if essential and questions are welcome. Otherwise build directly. '
    + (game
      ? 'Keep gameplay dominant. Match HUD and controls to the game world. Keep touch targets clear of play, score and safe areas.'
      : 'Choose one distinctive visual motif tied to the subject. Use real task-specific copy, clear type hierarchy and consistent spacing. Avoid generic card grids, decorative gradients and invented metrics unless requested.')
    + ' Check contrast, focus, wrapping and touch usability on narrow and wide screens.';
}
