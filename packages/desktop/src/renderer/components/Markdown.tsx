import React, { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({
  gfm: true,
  breaks: true,
});

export function Markdown({ text }: { text: string }): React.ReactElement {
  const html = useMemo(() => {
    try {
      const rendered = marked.parse(text, { async: false }) as string;
      return DOMPurify.sanitize(rendered, {
        ADD_ATTR: ['target'],
        FORBID_TAGS: ['style', 'form', 'input', 'button'],
      });
    } catch {
      return DOMPurify.sanitize(text);
    }
  }, [text]);

  return (
    <div
      className="markdown"
      onClick={(event) => {
        const target = event.target as HTMLElement;
        const anchor = target.closest('a');
        if (!anchor) return;
        const href = anchor.getAttribute('href') ?? '';
        if (/^https?:\/\//i.test(href)) {
          event.preventDefault();
          void window.nero.openExternal(href);
        }
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
