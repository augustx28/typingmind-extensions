/* TypingMind: adjustable AI response colors.
 * Edit the COLORS settings below, then save and refresh TypingMind.
 * An empty string ('') leaves that color setting unchanged.
 * Uses the same prose color variables as the original working script.
 * Works the same on phone and desktop.
 *
 * Response text colors apply in dark mode.
 * Thinking area: the thinking text and tool-call rows (like "Parallel Web
 * search ...") get regular (non-italic) text and warm gray colors in dark
 * and light mode. The "Worked for 6s" label and the thinking border's hover
 * highlight are left exactly as TypingMind draws them. The thinking settings
 * never touch your normal response text.
 * Agent descriptions: the line under an agent's name on the homepage, on the
 * new chat page and at the top of a chat, in dark and light mode.
 * Result cards: the boxes with a title and a link that a plugin shows above
 * a reply. The box is recolored in dark mode only (it's white in light mode).
 *
 * v7: a TypingMind update removed the data-element-id="thinking-block" tag
 * from the thinking box, so the box is now found by the clickable left
 * border inside it. If TypingMind brings the old tag back, that still works.
 * v8: added agent descriptions and result cards, which were still blue.
 *
 * Check which version is running: type tmFontColorsVersion in the console.
 * Disable this script and refresh to restore the original styling.
 */
(() => {
  'use strict';

  const VERSION = 8;

  // EDIT COLORS HERE. Example: bold: '#eeeae5'
  const COLORS = {
    // Normal response text (dark mode)
    body: '#dedbd7',           // Regular response text: warm light gray
    bold: '#dedbd7',           // Bold text
    headings: '#dedbd7',       // Shared heading color, including table headers
    bullets: '#dedbd7',        // Bullet dots only, not the text beside them
    numbers: '#dedbd7',        // Automatic list numbers only, not typed numbers

    // Thinking area, dark mode
    thinkingText: '#9a9894',   // Same warm tint as the body text, just dimmer
    thinkingBorder: '#62605d', // Thinking block left border

    // Thinking area, light mode
    lightThinkingText: '#6b6865',  // Warm gray, lighter than the answer text
    lightThinkingBorder: '#dad7d3', // Thinking block left border

    // Agent descriptions (homepage list, new chat page, top of a chat)
    agentText: '#a7a4a0',      // Dark mode: as bright as before, minus the blue
    lightAgentText: '#575450', // Light mode

    // Result cards, dark mode (the boxes with a title and a link)
    cardBackground: '#141312', // The box: near black with a slight warm tint
    cardHover: '#1f1e1c',      // The box while the mouse is on it
    cardBorder: '#33312f',     // Thin outline, so the box stands out on the phone too
    cardTitle: '#dedbd7',      // Title: same as the response text
    cardText: '#a7a4a0',       // Link on the card, and the search words above it

    // Result cards, light mode
    lightCardText: '#6b6865'   // Link on the card, and the search words above it
  };
  // Other dark thinkingText options: brighter '#a7a4a0', dimmer '#918f8c', pure gray '#999999'
  // Other cardBackground options: pure black '#000000', same as the message box '#0f0f0f',
  // softer warm gray '#1c1b1a'

  const STYLE_ID = 'tm-warm-gray-response-text';
  const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

  // Response colors go through Tailwind's dark-mode prose variables.
  const VARIABLES = {
    body: '--tw-prose-invert-body',
    bold: '--tw-prose-invert-bold',
    headings: '--tw-prose-invert-headings',
    bullets: '--tw-prose-invert-bullets',
    numbers: '--tw-prose-invert-counters'
  };

  /* ---------------- Thinking area selectors ---------------- */

  // Thinking box. Its color is hard-coded with a Tailwind class, so it
  // needs a direct override instead of the prose variables above.
  //  1. Current TypingMind: the box has no id, so it's found by the
  //     clickable left border it holds (a button with the class
  //     group/thinking-border).
  //  2. Older builds tagged the box itself with
  //     data-element-id="thinking-block". That only counts on the bordered
  //     box, so a wrapper around the "Worked for" label can never match.
  const THINKING = [
    'div:has(> .group\\/thinking-border)',
    '[data-element-id="thinking-block"].border-l-2'
  ];

  // Plugin call row: tool icon, "Parallel  Web search", then the arguments
  // in italics. It has no id, so it's matched by its classes inside AI
  // responses, and only when it shows italic arguments, so a header such as
  // "Worked for 6s" can never match. A row that's animating is left alone.
  const TOOL_ROW =
    '[data-element-id="response-block"] div.text-xs.truncate.w-full' +
    ':has(> button):has(> span.italic)' +
    ':not([class*="animate-"]):not([class*="shimmer"]):not(.text-transparent)' +
    ':not([data-element-id="citations-block"] *)';

  // Prose variables reset inside the thinking block, so bold text, headings,
  // list markers, links, quotes and inline code dim with the rest of it.
  const THINKING_VARIABLES = [
    '--tw-prose-bold',
    '--tw-prose-headings',
    '--tw-prose-bullets',
    '--tw-prose-counters',
    '--tw-prose-links',
    '--tw-prose-quotes',
    '--tw-prose-code'
  ];

  /* ---------------- Agent description selectors ---------------- */

  // Found by name first. The last two are a backup in case TypingMind drops
  // a name: they catch the same blue-gray text (text-slate-600) inside the
  // homepage agent list and the agent header. They also cover the reorder
  // tip in the list's Edit mode and the labels in the agent details window.
  const AGENT_TEXT = [
    '[data-element-id="character-description"]',
    '[data-element-id="current-character-description"]',
    '[data-element-id="pinned-characters-container"] div.text-slate-600',
    '[data-element-id="current-character"] .text-slate-600'
  ];

  /* ---------------- Result card selectors ---------------- */

  // TypingMind names a card that opens a page "...-card-link" and one
  // without a link "...-card-item". This matches both.
  const CARD = '[data-element-id^="plugins-response-card-"]';

  // The search words sit right above the row that holds the cards.
  const CARD_LABEL = `.text-gray-500:has(+ div > ${CARD})`;

  // Light rules skip anything inside .dark and dark rules need it, so the
  // two never overlap, wherever TypingMind puts its .dark class.
  const THEMES = [
    {
      scope: (selector) => `${selector}:not(.dark *)`,
      text: 'lightThinkingText',
      border: 'lightThinkingBorder',
      agentText: 'lightAgentText',
      cardText: 'lightCardText'
    },
    {
      scope: (selector) => `.dark ${selector}`,
      text: 'thinkingText',
      border: 'thinkingBorder',
      agentText: 'agentText',
      cardText: 'cardText',
      cardTitle: 'cardTitle',
      cardBackground: 'cardBackground',
      cardHover: 'cardHover',
      cardBorder: 'cardBorder'
    }
  ];

  function color(key) {
    const value = COLORS[key];
    return typeof value === 'string' && HEX_COLOR.test(value.trim())
      ? value.trim()
      : '';
  }

  function rule(selectors, declarations) {
    return `${selectors.join(',\n')} {\n  ${declarations.join('\n  ')}\n}`;
  }

  function themeRules(theme) {
    const rules = [];
    const text = color(theme.text);
    const border = color(theme.border);
    const scope = theme.scope;
    const thinking = THINKING.map(scope);

    if (text) {
      rules.push(rule(thinking, [
        `color: ${text} !important;`,
        ...THINKING_VARIABLES.map((variable) => `${variable}: ${text} !important;`)
      ]));

      // The row itself, so its text inherits the color and anything inside
      // with its own effect keeps it. Icons get it directly. Own rule: a
      // browser without :has() then drops only this one.
      rules.push(rule([scope(TOOL_ROW), scope(`${TOOL_ROW} svg`)], [`color: ${text};`]));
    }

    if (border) {
      rules.push(rule(thinking, [`border-left-color: ${border} !important;`]));
    }

    rules.push(...agentRules(theme), ...cardRules(theme));

    return rules;
  }

  function agentRules(theme) {
    const text = color(theme.agentText);
    return text
      ? [rule(AGENT_TEXT.map(theme.scope), [`color: ${text} !important;`])]
      : [];
  }

  function cardRules(theme) {
    const rules = [];
    const scope = theme.scope;
    const background = color(theme.cardBackground);
    const hover = color(theme.cardHover);
    const border = color(theme.cardBorder);
    const title = color(theme.cardTitle);
    const text = color(theme.cardText);

    if (background) {
      rules.push(rule([scope(CARD)], [`background-color: ${background} !important;`]));
    }

    // Only cards that open a page react to the mouse, same as before. Phones
    // are skipped: they'd keep a card stuck on this color after a tap.
    if (hover) {
      rules.push(
        `@media (hover: hover) {\n${
          rule([scope(`a${CARD}:hover`)], [`background-color: ${hover} !important;`])
        }\n}`
      );
    }

    // Drawn as part of the card's own shadow, so the card keeps its exact
    // size and pictures are never framed.
    if (border) {
      rules.push(rule([scope(CARD)], [`--tw-ring-shadow: inset 0 0 0 1px ${border} !important;`]));
    }

    if (title) {
      rules.push(rule([scope(CARD)], [`color: ${title} !important;`]));
    }

    // Own rule for the label: a browser without :has() drops only that one.
    if (text) {
      rules.push(rule([scope(`${CARD} .text-gray-500`)], [`color: ${text} !important;`]));
      rules.push(rule([scope(CARD_LABEL)], [`color: ${text} !important;`]));
    }

    return rules;
  }

  function buildCss() {
    const rules = [];
    const regular = ['font-style: normal !important;'];

    // Regular (non-italic) thinking text and tool arguments in every theme
    rules.push(rule(THINKING, regular));
    rules.push(rule([`${TOOL_ROW} .italic`], regular));

    const responseDeclarations = Object.keys(VARIABLES)
      .filter((key) => color(key))
      .map((key) => `${VARIABLES[key]}: ${color(key)} !important;`);

    if (responseDeclarations.length) {
      rules.push(rule(['[data-element-id="ai-response"].prose'], responseDeclarations));
    }

    THEMES.forEach((theme) => rules.push(...themeRules(theme)));

    return rules.join('\n\n');
  }

  function install() {
    let style = document.getElementById(STYLE_ID);

    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(style);
    }

    style.textContent = buildCss();
    window.tmFontColorsVersion = VERSION;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', install, { once: true });
  } else {
    install();
  }
})();
