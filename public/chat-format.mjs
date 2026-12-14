import MarkdownIt from './markdown-it.mjs';

const markdown = new MarkdownIt({ html: false, breaks: true });
// Images in a model answer stay as text. They never contact a third-party host.
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);

const providerTags = ['ElicitationsGroup', 'Elicitation', 'FollowUp', 'Image'];
const tags = providerTags.join('|');
const attributesPattern = String.raw`(?:[^"'<>]|"[^"]*"|'[^']*')*`;
const protocol = new RegExp(String.raw`(` + '`+[^\n`]+`+' + String.raw`)|(<\/?(?:${tags})\b${attributesPattern}>)`, 'gi');
const partialTag = new RegExp(String.raw`<\/?(?:${tags})\b${attributesPattern}(?:"[^"]*|'[^']*)?$`, 'i');
const prefix = /<\/?([a-z]*)$/i;

function attributes(tag) {
  const values = Object.create(null);
  for (const match of tag.matchAll(/\s(message|label|query)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    values[match[1].toLowerCase()] = markdown.utils.unescapeAll(match[2] ?? match[3]).trim();
  }
  return values;
}

export function parseAnswer(source, live) {
  let fence;
  let group;
  const groups = [];
  const lines = source.split(/(?<=\n)/u);
  let prose = '';
  let text = '';
  const flush = () => {
    let cleaned = prose.replace(protocol, (full, code, tag) => {
      if (code) return code;
      if (/^<\/ElicitationsGroup/i.test(tag)) {
        group = undefined;
      } else if (/^<ElicitationsGroup/i.test(tag)) {
        group = { title: attributes(tag).message, choices: [] };
        groups.push(group);
      } else if (!/^<\/?Image\b/i.test(tag)) {
        const { label, query } = attributes(tag);
        if (label && query) {
          if (!group) {
            group = { choices: [] };
            groups.push(group);
          }
          if (group.choices.length < 8) group.choices.push({ label, query });
        }
      }
      // Keep list and paragraph boundaries when a provider emits tags inline.
      return '\n';
    });
    const unfinished = cleaned.match(partialTag);
    if (unfinished) cleaned = cleaned.slice(0, unfinished.index);
    const starting = live && cleaned.match(prefix);
    if (starting && providerTags.some(tag => tag.toLowerCase().startsWith(starting[1].toLowerCase()))) {
      cleaned = cleaned.slice(0, starting.index);
    }
    text += cleaned;
    prose = '';
  };

  for (const line of lines) {
    const boundary = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)/);
    if (fence) {
      text += line;
      if (boundary && boundary[1][0] === fence[0] &&
          boundary[1].length >= fence.length && !boundary[2].trim()) fence = undefined;
    } else if (boundary) {
      flush();
      text += line;
      fence = boundary[1];
    } else {
      prose += line;
    }
  }
  flush();
  return { text: text.trim(), groups: groups.filter(item => item.choices.length) };
}

export function renderMarkdown(text) {
  return markdown.render(text);
}
