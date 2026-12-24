import { renderChartBlocks } from './charts.js';

/** Render GFM locally, then sanitize before adding any trusted UI controls. */
export function renderMarkdown(text, evidence = []) {
  const template = document.createElement('template');
  if (!window.marked || !window.DOMPurify) {
    const fallback = document.createElement('pre');
    fallback.textContent = String(text || '');
    template.content.append(fallback);
    return template.innerHTML;
  }
  template.innerHTML = window.DOMPurify.sanitize(window.marked.parse(String(text || ''), {
    gfm: true, breaks: false, async: false,
  }), { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe'], FORBID_ATTR: ['style'] });

  for (const link of template.content.querySelectorAll('a')) {
    const href = link.getAttribute('href');
    if (!href) continue;
    let target;
    try { target = new URL(href, window.location.href); } catch { link.removeAttribute('href'); continue; }
    if (!['http:', 'https:'].includes(target.protocol)) { link.removeAttribute('href'); continue; }
    if (target.origin === window.location.origin && /\/api\/sessions\/[^/]+\/artifacts\//.test(target.pathname)) {
      link.setAttribute('download', '');
    } else if (target.origin !== window.location.origin) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
  }
  // Samples can contain attacker-controlled Markdown; images may only use local artifacts.
  for (const image of template.content.querySelectorAll('img')) {
    let url;
    try { url = new URL(image.getAttribute('src'), window.location.href); } catch { image.remove(); continue; }
    if (url.origin !== window.location.origin || !/^\/api\/sessions\/[^/]+\/artifacts\//.test(url.pathname)) image.remove();
    else { image.removeAttribute('srcset'); image.loading = 'lazy'; }
  }
  const ids = new Set(evidence.map(item => item.id));
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('pre, code, a')) textNodes.push(walker.currentNode);
  for (const node of textNodes) {
    const value = node.textContent;
    const pattern = /\[evidence:(e_[a-f0-9]+)\]/g;
    let match, offset = 0;
    const fragment = document.createDocumentFragment();
    while ((match = pattern.exec(value))) {
      if (!ids.has(match[1])) continue;
      fragment.append(document.createTextNode(value.slice(offset, match.index)));
      const link = document.createElement('a');
      link.href = `#evidence-${match[1]}`;
      link.className = 'evidence-link';
      link.dataset.evidence = match[1];
      link.textContent = 'View evidence';
      fragment.append(link);
      offset = match.index + match[0].length;
    }
    if (offset) { fragment.append(document.createTextNode(value.slice(offset))); node.replaceWith(fragment); }
  }
  renderChartBlocks(template.content);
  for (const pre of template.content.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    if (code.classList.contains('language-asm')) code.classList.replace('language-asm', 'language-nasm');
    if (code.classList.contains('language-sh')) code.classList.replace('language-sh', 'language-bash');
    pre.classList.add('code-block');
    const wrapper = document.createElement('div');
    wrapper.className = 'code-wrap';
    const copy = document.createElement('button');
    copy.type = 'button'; copy.className = 'code-copy'; copy.title = 'Copy code'; copy.textContent = 'Copy';
    pre.replaceWith(wrapper);
    wrapper.append(copy, pre);
  }
  // Wrap wide tables in a scroll container without widening the chat column.
  for (const table of template.content.querySelectorAll('table')) {
    if (table.parentElement?.classList.contains('markdown-table')) continue;
    const scroll = document.createElement('div');
    scroll.className = 'markdown-table';
    scroll.tabIndex = 0;
    table.replaceWith(scroll);
    scroll.append(table);
  }
  return template.innerHTML;
}
